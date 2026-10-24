import type { ManagedTransaction } from "neo4j-driver";
import { who, type Identity } from "../auth/identity";
import { ensureConstraints } from "../db/constraints";
import type { GraphDb } from "../db/neo4j";
import { ApiError } from "../errors";
import { relationIdentityOf, relationProps, withProps, type FactChange } from "../ingest/changes";
import { checkKey } from "../model/keys";
import { RELATION_TYPE_NAMES, relationSpec, type FactState, type NodeType, type RelationType } from "../model/model";
import { moveCurations } from "./CurationService";
import { refreshNodeStatus } from "./nodeStatus";
import { partsOf } from "./parts";
import { resolveKeys } from "./resolve";

export type AliasResult = { key: string; alias: string; created: boolean };

export type MergeResult = {
  mergeId: string;
  from: string;
  into: string;
  actor: string;
  relations: { moved: number; deduplicated: number };
  claims: { moved: number; deduplicated: number };
  aliases: string[];
};

export type RetireResult = {
  retirementId: string;
  node: string;
  parts: string[];
  by: string;
  counts: { nodes: number; relations: number };
};

type RelRow = { eid: string; props: Record<string, unknown>; from: string; to: string };

const NODE_META = new Set(["key", "type", "createdAt", "status"]);

/** Quem pediu, como fica no apelido e na mescla. */
const byProps = (identity: Identity) => ({ by: who(identity), bySubject: identity.subject, byKind: identity.kind });

/** Identidade dos nós: apelidos e mescla auditada. */
export class NodeService {
  constructor(private readonly db: GraphDb) {}

  async addAlias(key: string, alias: string, reason: string | undefined, identity: Identity): Promise<AliasResult> {
    const a = checkKey(alias);
    if (!a.ok) throw new ApiError(422, `Apelido inválido: ${a.error}`);
    await ensureConstraints(this.db);

    return this.db.writeTx(async (tx) => {
      const canonical = await this.canonical(tx, key);
      const k = checkKey(canonical);
      if (k.ok && k.type !== a.type) {
        throw new ApiError(422, `O apelido "${alias}" é de ${a.type}, mas o nó "${canonical}" é ${k.type}`);
      }
      if (alias === canonical) throw new ApiError(409, `"${alias}" já é a chave do nó`);

      const res = await tx.run(
        `OPTIONAL MATCH (n:Node {key: $alias})
         OPTIONAL MATCH (:Alias {key: $alias})-[:ALIAS_OF]->(t:Node)
         RETURN n.key AS node, t.key AS target`,
        { alias },
      );
      const { node, target } = res.records[0].toObject() as { node: string | null; target: string | null };
      if (node) throw new ApiError(409, `"${alias}" já é um nó. Para juntar os dois, use POST /nodes/merge`);
      if (target === canonical) return { key: canonical, alias, created: false };
      if (target) throw new ApiError(409, `"${alias}" já é apelido de "${target}"`);

      await tx.run(
        `MATCH (n:Node {key: $key})
         CREATE (:Alias {key: $alias, reason: $reason, createdAt: $now, by: $by, bySubject: $bySubject, byKind: $byKind})-[:ALIAS_OF]->(n)`,
        { key: canonical, alias, reason: reason ?? null, now: new Date().toISOString(), ...byProps(identity) },
      );
      return { key: canonical, alias, created: true };
    });
  }

  /**
   * Mescla `from` em `into`: move afirmações de nó e de relação, resolve colisões pela afirmação mais recente,
   * completa propriedades que faltam em `into`, transforma `from` e seus apelidos em apelidos de `into`,
   * apaga `from` e registra a mescla, com quem a pediu. Só uma pessoa mescla: um token de serviço recebe 403.
   */
  async merge(fromKey: string, intoKey: string, reason: string, identity: Identity): Promise<MergeResult> {
    if (identity.kind === "service") throw new ApiError(403, "Só uma pessoa mescla nós: entre com a sua sessão");
    await ensureConstraints(this.db);
    const actor = who(identity);
    const mergeId = crypto.randomUUID();

    return this.db.writeTx(async (tx) => {
      const from = await this.canonical(tx, fromKey);
      const into = await this.canonical(tx, intoKey);
      if (from === into) throw new ApiError(422, `"${fromKey}" e "${intoKey}" já são o mesmo nó (${into})`);
      const ft = checkKey(from);
      const it = checkKey(into);
      if (!ft.ok || !it.ok || ft.type !== it.type) {
        throw new ApiError(422, `Só nós do mesmo tipo podem ser mesclados ("${from}" e "${into}")`);
      }

      const relations = { moved: 0, deduplicated: 0 };
      for (const type of RELATION_TYPE_NAMES) {
        for (const rel of await this.relationsOf(tx, type, from)) {
          const moved = await this.moveRelation(tx, type, rel, from, into);
          relations[moved ? "moved" : "deduplicated"]++;
        }
      }
      const claims = await this.moveClaims(tx, from, into);
      await moveCurations(tx, from, into);

      const res = await tx.run(
        `MATCH (f:Node {key: $from}), (i:Node {key: $into})
         OPTIONAL MATCH (a:Alias)-[x:ALIAS_OF]->(f)
         RETURN properties(f) AS fp, properties(i) AS ip, collect(a.key) AS aliases`,
        { from, into },
      );
      const { fp, ip, aliases } = res.records[0].toObject() as {
        fp: Record<string, unknown>;
        ip: Record<string, unknown>;
        aliases: string[];
      };
      const missing = Object.fromEntries(Object.entries(fp).filter(([k]) => !NODE_META.has(k) && ip[k] === undefined));

      const now = new Date().toISOString();
      await tx.run(
        `MATCH (f:Node {key: $from}), (i:Node {key: $into})
         SET i += $missing
         WITH f, i
         OPTIONAL MATCH (a:Alias)-[x:ALIAS_OF]->(f)
         FOREACH (_ IN CASE WHEN a IS NULL THEN [] ELSE [1] END | CREATE (a)-[:ALIAS_OF]->(i) DELETE x)
         WITH DISTINCT f, i
         DETACH DELETE f
         WITH i
         CREATE (:Alias {key: $from, reason: $aliasReason, createdAt: $now, by: $by, bySubject: $bySubject, byKind: $byKind})-[:ALIAS_OF]->(i)
         CREATE (:Merge {id: $mergeId, from: $from, into: $into, reason: $reason, actor: $by, actorSubject: $bySubject,
                         actorKind: $byKind, at: $now, summary: $summary})-[:MERGED_INTO]->(i)`,
        {
          from,
          into,
          missing,
          now,
          mergeId,
          reason,
          ...byProps(identity),
          aliasReason: `mescla em ${into}: ${reason}`,
          summary: JSON.stringify({ relations, claims }),
        },
      );

      await refreshNodeStatus(tx, [into]);
      return { mergeId, from, into, actor, relations, claims, aliases: [from, ...aliases] };
    });
  }

  /**
   * O nó deixou de existir, segundo uma pessoa: tudo o que as fontes afirmam sobre ele e sobre as partes escolhidas
   * (`parts`, que precisam ser partes dele: ver `partsOf`) vira stale, em todas as fontes e escopos, sem apagar o
   * histórico. Fica um `:Retirement` com quem, quando, por quê, a evidência e o que virou stale. Não é definitivo: a
   * próxima carga de qualquer fonte que ainda os afirme os traz de volta. Só uma pessoa aposenta um nó.
   */
  async retire(key: string, reason: string, evidence: string, parts: string[], identity: Identity): Promise<RetireResult> {
    if (identity.kind === "service") throw new ApiError(403, "Só uma pessoa aposenta um nó: entre com a sua sessão");
    await ensureConstraints(this.db);
    const retirementId = crypto.randomUUID();

    return this.db.writeTx(async (tx) => {
      const node = await this.canonical(tx, key);
      const known = new Set((await partsOf(tx, node)).map((p) => p.node.key as string));
      const wanted = [...new Set(await Promise.all(parts.map((p) => this.canonical(tx, p))))];
      const foreign = wanted.filter((p) => !known.has(p));
      if (foreign.length > 0) {
        throw new ApiError(422, `Não são partes de "${node}": ${foreign.join(", ")}`, { foreign });
      }
      const keys = [node, ...wanted];

      const changes: FactChange[] = [];
      const claims = await tx.run(
        `MATCH (c:Claim {status: 'current'})-[:CLAIMS]->(n:Node) WHERE n.key IN $keys AND c.revision IS NULL
         SET c.status = 'stale'
         RETURN n.key AS key, n.type AS type, c.evidence AS evidence, c.state AS state`,
        { keys },
      );
      for (const r of claims.records) {
        changes.push({
          change: "stale",
          node: { key: r.get("key"), type: r.get("type") as NodeType },
          state: (r.get("state") as FactState | null) ?? "observed",
          evidence: r.get("evidence"),
        });
      }
      const touched = new Set(keys);
      let relations = 0;
      for (const type of RELATION_TYPE_NAMES) {
        const res = await tx.run(
          `MATCH (a:Node)-[r:${type} {status: 'current'}]->(b:Node) WHERE (a.key IN $keys OR b.key IN $keys) AND r.revision IS NULL
           SET r.status = 'stale'
           RETURN a.key AS a, b.key AS b, properties(r) AS r`,
          { keys },
        );
        relations += res.records.length;
        for (const r of res.records) {
          const rel = r.get("r") as Record<string, unknown>;
          const identity = relationIdentityOf(type, rel);
          changes.push({
            change: "stale",
            relation: { type, from: r.get("a"), to: r.get("b"), ...(identity ? { identity } : {}) },
            state: (rel.state as FactState | undefined) ?? "observed",
            evidence: rel.evidence as string,
            ...withProps(relationProps(type, rel)),
          });
          touched.add(r.get("a") as string).add(r.get("b") as string);
        }
      }

      const by = byProps(identity);
      await tx.run(
        `MATCH (n:Node) WHERE n.key IN $keys
         WITH collect(n) AS ns
         CREATE (x:Retirement {id: $id, node: $node, parts: $parts, reason: $reason, evidence: $evidence, at: $at,
                               by: $by, bySubject: $bySubject, byKind: $byKind, changes: $changes})
         FOREACH (n IN ns | CREATE (x)-[:RETIRED]->(n))`,
        { keys, id: retirementId, node, parts: wanted, reason, evidence, at: new Date().toISOString(), ...by, changes: JSON.stringify(changes) },
      );
      await refreshNodeStatus(tx, touched);
      return { retirementId, node, parts: wanted, by: by.by, counts: { nodes: claims.records.length, relations } };
    });
  }

  private async canonical(tx: ManagedTransaction, key: string): Promise<string> {
    const c = (await resolveKeys(tx, [key])).get(key);
    if (!c) throw new ApiError(404, `Nó "${key}" não encontrado (nem como apelido)`);
    return c;
  }

  private async relationsOf(tx: ManagedTransaction, type: RelationType, key: string): Promise<RelRow[]> {
    const res = await tx.run(
      `MATCH (a:Node)-[r:${type}]->(b:Node)
       WHERE a.key = $key OR b.key = $key
       RETURN DISTINCT elementId(r) AS eid, properties(r) AS props, a.key AS from, b.key AS to`,
      { key },
    );
    return res.records.map((r) => r.toObject() as RelRow);
  }

  /** Recria a relação em `into`. Se já há afirmação igual (mesma fonte, escopo e identidade), fica a mais recente. */
  private async moveRelation(tx: ManagedTransaction, type: RelationType, rel: RelRow, from: string, into: string): Promise<boolean> {
    const a = rel.from === from ? into : rel.from;
    const b = rel.to === from ? into : rel.to;
    const identity = relationSpec(type)
      .identityProps.map((p) => `coalesce(e.${p}, '') = coalesce($props.${p}, '')`)
      .join(" AND ");

    const res = await tx.run(
      `MATCH (:Node {key: $a})-[e:${type} {source: $props.source, scopeKey: $props.scopeKey}]->(:Node {key: $b})
       WHERE elementId(e) <> $eid ${identity ? `AND ${identity}` : ""}
       RETURN elementId(e) AS eid, e.observedAt AS observedAt
       LIMIT 1`,
      { a, b, props: rel.props, eid: rel.eid },
    );
    const dup = res.records[0]?.toObject() as { eid: string; observedAt: string } | undefined;

    if (dup) {
      if ((rel.props.observedAt as string) > dup.observedAt) {
        await tx.run(`MATCH ()-[e]->() WHERE elementId(e) = $eid SET e = $props`, { eid: dup.eid, props: rel.props });
      }
    } else {
      await tx.run(
        `MATCH (a:Node {key: $a}), (b:Node {key: $b})
         CREATE (a)-[e:${type}]->(b)
         SET e = $props`,
        { a, b, props: rel.props },
      );
    }
    await tx.run(`MATCH ()-[r]->() WHERE elementId(r) = $eid DELETE r`, { eid: rel.eid });
    return !dup;
  }

  private async moveClaims(tx: ManagedTransaction, from: string, into: string): Promise<{ moved: number; deduplicated: number }> {
    const res = await tx.run(
      `MATCH (c:Claim)-[:CLAIMS]->(:Node {key: $from})
       OPTIONAL MATCH (d:Claim {source: c.source, scopeKey: c.scopeKey})-[:CLAIMS]->(:Node {key: $into})
       RETURN c.id AS id, c.observedAt AS observedAt, d.id AS dupId, d.observedAt AS dupObservedAt`,
      { from, into },
    );
    let moved = 0;
    let deduplicated = 0;
    for (const r of res.records) {
      const { id, observedAt, dupId, dupObservedAt } = r.toObject() as Record<string, string | null>;
      if (dupId) {
        deduplicated++;
        const [keep, drop] = (observedAt as string) > (dupObservedAt as string) ? [id, dupId] : [dupId, id];
        await tx.run(`MATCH (c:Claim {id: $drop}) DETACH DELETE c`, { drop });
        if (keep !== id) continue;
      } else {
        moved++;
      }
      await tx.run(
        `MATCH (c:Claim {id: $id})-[k:CLAIMS]->(:Node {key: $from}), (i:Node {key: $into})
         DELETE k CREATE (c)-[:CLAIMS]->(i)`,
        { id, from, into },
      );
    }
    return { moved, deduplicated };
  }
}
