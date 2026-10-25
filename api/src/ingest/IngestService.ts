import type { ManagedTransaction } from "neo4j-driver";
import { who, type Identity } from "../auth/identity";
import { ensureConstraints } from "../db/constraints";
import type { GraphDb } from "../db/neo4j";
import { ApiError } from "../errors";
import { applyRejections } from "../graph/CurationService";
import { refreshNodeStatus } from "../graph/nodeStatus";
import { resolveKeys } from "../graph/resolve";
import { RELATION_TYPE_NAMES, relationSpec, type FactState, type NodeType, type RelationType, type SnapshotState } from "../model/model";
import { changedBefore, relationIdentityOf, relationProps, withProps, type FactChange } from "./changes";
import { canonicalScope, relationIdentity, type NodeFact, type RelationFact, type Snapshot } from "./payload";

export type OutcomeCounts = { created: number; updated: number; unchanged: number; stale: number };

export type IngestResult = {
  loadId: string;
  source: string;
  scope: Record<string, string>;
  observedAt: string;
  state: SnapshotState;
  counts: { nodes: OutcomeCounts; relations: OutcomeCounts; referenced: number };
  /** O que entrou, mudou e virou stale, comparado ao retrato anterior do escopo. O que ficou igual não entra. */
  changes: FactChange[];
  /** A carga foi só conferida: as contagens são as de uma carga de verdade, mas nada foi gravado. */
  dryRun?: true;
};

/** Aposentadoria de um escopo: o que deixou de existir, por quê e onde isso está registrado. Quem aposenta vem à parte. */
export type RetireRequest = {
  scope: Record<string, string>;
  observedAt: string;
  reason: string;
  evidence: string;
};

export type RetireResult = {
  scope: Record<string, string>;
  observedAt: string;
  retiredBy: string;
  sources: {
    source: string;
    loadId: string;
    counts: { nodes: { stale: number }; relations: { stale: number } };
    changes: FactChange[];
  }[];
};

type Outcome = "created" | "updated" | "unchanged";

/** Desfaz a transação de uma carga conferida (`dryRun`), levando o resultado para fora dela. */
class DryRun extends Error {
  constructor(readonly result: IngestResult) {
    super("dry-run");
  }
}

const zero = (): OutcomeCounts => ({ created: 0, updated: 0, unchanged: 0, stale: 0 });

function groupBy<T, K extends string>(items: T[], key: (t: T) => K): Map<K, T[]> {
  const m = new Map<K, T[]>();
  for (const it of items) {
    const k = key(it);
    m.set(k, [...(m.get(k) ?? []), it]);
  }
  return m;
}

/**
 * Carga por retrato. Numa transação:
 * trava o escopo (source + scope), recusa retrato mais antigo que o último, resolve apelidos,
 * grava afirmações de nó (Claim) e de relação (relação paralela por source e escopo),
 * cria nós referenciados para pontas desconhecidas, marca como stale o que a fonte deixou de afirmar
 * e recalcula a vigência (`status`) dos nós tocados.
 */
export class IngestService {
  constructor(private readonly db: GraphDb) {}

  /**
   * Com `dryRun`, a carga roda inteira (as mesmas recusas e as mesmas contagens, inclusive o que viraria stale) e a
   * transação é desfeita no fim.
   */
  /** `identity`: quem mandou a carga (a pessoa, o token ou a chave de API), gravado na carga. */
  async ingest(snapshot: Snapshot, { dryRun = false, identity }: { dryRun?: boolean; identity?: Identity } = {}): Promise<IngestResult> {
    try {
      return await this.load(snapshot, dryRun, identity);
    } catch (err) {
      if (err instanceof DryRun) return { ...err.result, dryRun: true };
      throw err;
    }
  }

  private async load(snapshot: Snapshot, dryRun: boolean, identity?: Identity): Promise<IngestResult> {
    await ensureConstraints(this.db);
    const loadId = crypto.randomUUID();
    const receivedAt = new Date().toISOString();

    return this.db.writeTx(async (tx) => {
      const rev = snapshot.revision;
      const ctx: Ctx = {
        tx,
        loadId,
        source: snapshot.source,
        scopeKey: snapshot.scopeKey,
        observedAt: snapshot.observedAt,
        state: snapshot.state,
        revision: rev?.frozen ? rev.commit : null,
        changes: [],
      };
      const counts = { nodes: zero(), relations: zero(), referenced: 0 };

      await this.lockScope(ctx);
      const { nodes, relations } = await this.resolveAliases(tx, snapshot);

      const declared = new Set(nodes.map((n) => n.key));
      const known = await resolveKeys(tx, [...new Set(relations.flatMap((r) => [r.from, r.to]))]);
      const referenced = new Map<string, NodeType>();
      for (const r of relations) {
        if (!declared.has(r.from) && !known.has(r.from)) referenced.set(r.from, r.fromType);
        if (!declared.has(r.to) && !known.has(r.to)) referenced.set(r.to, r.toType);
      }

      for (const o of await this.upsertNodes(ctx, nodes)) counts.nodes[o]++;
      counts.referenced = await this.createReferenced(ctx, referenced);
      for (const o of await this.upsertRelations(ctx, relations)) counts.relations[o]++;
      // O que uma pessoa rejeitou não volta ao retrato só porque o agente o afirmou de novo.
      if (ctx.state === "inferred") await applyRejections(tx, loadId);
      const staleNodes = await this.staleClaims(ctx);
      const staleEnds = await this.staleRelations(ctx);
      counts.nodes.stale = staleNodes.length;
      counts.relations.stale = staleEnds.count;
      await refreshNodeStatus(tx, [
        ...nodes.map((n) => n.key),
        ...relations.flatMap((r) => [r.from, r.to]),
        ...staleNodes,
        ...staleEnds.keys,
      ]);

      // A revisão fica no escopo: de que componente o retrato é versão, de que commit, e se é congelado; e quem o montou.
      await tx.run(
        `MATCH (s:Scope {id: $scopeId})
         SET s.lastObservedAt = $observedAt, s.lastLoadId = $loadId, s.state = $state,
             s.revisionOf = $revisionOf, s.commit = $commit, s.version = $version, s.frozen = $frozen,
             s.producer = $producer, s.producerVersion = $producerVersion
         CREATE (l:Load {id: $loadId, source: $source, scopeKey: $scopeKey, observedAt: $observedAt,
                         receivedAt: $receivedAt, counts: $counts, changes: $changes, commit: $commit, state: $state,
                         producer: $producer, producerVersion: $producerVersion, loadedBy: $loadedBy,
                         loadedBySubject: $loadedBySubject, loadedByKind: $loadedByKind})-[:OF_SCOPE]->(s)`,
        {
          ...params(ctx),
          scopeId: scopeId(ctx),
          receivedAt,
          counts: JSON.stringify(counts),
          changes: JSON.stringify(ctx.changes),
          revisionOf: rev?.component ?? null,
          commit: rev?.commit ?? null,
          version: rev?.version ?? null,
          frozen: rev?.frozen ?? false,
          producer: snapshot.producer?.name ?? null,
          producerVersion: snapshot.producer?.version ?? null,
          loadedBy: identity ? who(identity) : null,
          loadedBySubject: identity?.subject ?? null,
          loadedByKind: identity?.kind ?? null,
        },
      );

      const result = {
        loadId,
        source: snapshot.source,
        scope: snapshot.scope,
        observedAt: snapshot.observedAt,
        state: snapshot.state,
        counts,
        changes: ctx.changes,
      };
      if (dryRun) throw new DryRun(result);
      return result;
    });
  }

  /**
   * Aposenta um escopo: para cada fonte que já carregou nele, é como se ela enviasse um retrato vazio. Tudo o que as
   * fontes afirmavam no escopo vira stale, e a vigência dos nós é recalculada. Serve para o que deixou de existir e
   * cujas fontes não vão mais publicar (ex.: um componente removido, com o repositório excluído). Uma transação só:
   * ou todas as fontes do escopo são aposentadas, ou nenhuma. Cada fonte ganha um `:Load` com quem aposentou, o
   * motivo e a evidência. Uma carga posterior de qualquer fonte no escopo volta a valer normalmente. Quem aposenta é
   * a identidade da requisição: uma pessoa pelo console ou um sistema com token.
   */
  async retire(req: RetireRequest, identity: Identity): Promise<RetireResult> {
    await ensureConstraints(this.db);
    const scopeKey = canonicalScope(req.scope);
    const receivedAt = new Date().toISOString();

    return this.db.writeTx(async (tx) => {
      const found = await tx.run(`MATCH (s:Scope {scopeKey: $scopeKey}) RETURN s.source AS source ORDER BY source`, { scopeKey });
      const sources = found.records.map((r) => r.get("source") as string);
      if (sources.length === 0) throw new ApiError(404, `Nenhuma fonte carregou o escopo ${scopeKey}`);

      const result: RetireResult = { scope: req.scope, observedAt: req.observedAt, retiredBy: who(identity), sources: [] };
      const touched: string[] = [];
      for (const source of sources) {
        // A aposentadoria não afirma nada: o estado não é gravado.
        const ctx: Ctx = {
          tx,
          loadId: crypto.randomUUID(),
          source,
          scopeKey,
          observedAt: req.observedAt,
          state: "observed",
          revision: null,
          changes: [],
        };
        await this.lockScope(ctx);
        // Sem nada gravado nesta carga, tudo o que a fonte afirmava no escopo fica com outro loadId e vira stale.
        const staleNodes = await this.staleClaims(ctx);
        const staleEnds = await this.staleRelations(ctx);
        touched.push(...staleNodes, ...staleEnds.keys);
        const counts = { nodes: { stale: staleNodes.length }, relations: { stale: staleEnds.count } };
        await tx.run(
          `MATCH (s:Scope {id: $scopeId})
           SET s.lastObservedAt = $observedAt, s.lastLoadId = $loadId
           CREATE (l:Load {id: $loadId, source: $source, scopeKey: $scopeKey, observedAt: $observedAt,
                           receivedAt: $receivedAt, counts: $counts, changes: $changes, retiredBy: $retiredBy,
                           retiredBySubject: $retiredBySubject, retiredByKind: $retiredByKind, reason: $reason,
                           evidence: $evidence})-[:OF_SCOPE]->(s)`,
          {
            ...params(ctx),
            scopeId: scopeId(ctx),
            receivedAt,
            counts: JSON.stringify(counts),
            changes: JSON.stringify(ctx.changes),
            retiredBy: result.retiredBy,
            retiredBySubject: identity.subject,
            retiredByKind: identity.kind,
            reason: req.reason,
            evidence: req.evidence,
          },
        );
        result.sources.push({ source, loadId: ctx.loadId, counts, changes: ctx.changes });
      }
      await refreshNodeStatus(tx, touched);
      return result;
    });
  }

  /** Serializa cargas do mesmo escopo e recusa retrato fora de ordem. */
  private async lockScope(ctx: Ctx): Promise<void> {
    const res = await ctx.tx.run(
      `MERGE (s:Scope {id: $scopeId})
       ON CREATE SET s.source = $source, s.scopeKey = $scopeKey
       WITH s, s.lastObservedAt AS last
       SET s.lock = $loadId
       RETURN last`,
      { ...params(ctx), scopeId: scopeId(ctx) },
    );
    const last = res.records[0]?.get("last") as string | null;
    if (last && ctx.observedAt < last) {
      throw new ApiError(
        409,
        `Retrato mais antigo que o último deste escopo (${last}). Cargas de um escopo precisam vir em ordem.`,
        undefined,
        "outdated_snapshot",
      );
    }
  }

  /** Troca apelidos pela chave canônica. Duas entradas que caem no mesmo nó recusam a carga. */
  private async resolveAliases(tx: ManagedTransaction, s: Snapshot): Promise<{ nodes: NodeFact[]; relations: RelationFact[] }> {
    const keys = [...new Set([...s.nodes.map((n) => n.key), ...s.relations.flatMap((r) => [r.from, r.to])])];
    const canonical = await resolveKeys(tx, keys);
    const c = (k: string) => canonical.get(k) ?? k;
    const errors: string[] = [];

    const nodes = s.nodes.map((n) => ({ ...n, key: c(n.key) }));
    const seenNodes = new Map<string, string>();
    s.nodes.forEach((n, i) => {
      const prev = seenNodes.get(nodes[i].key);
      if (prev !== undefined) errors.push(`nós "${prev}" e "${n.key}" são o mesmo nó (${nodes[i].key}) por apelido`);
      seenNodes.set(nodes[i].key, n.key);
    });

    const relations = s.relations.map((r) => ({ ...r, from: c(r.from), to: c(r.to) }));
    const seenRels = new Set<string>();
    relations.forEach((r, i) => {
      const id = relationIdentity(r);
      if (seenRels.has(id)) {
        const o = s.relations[i];
        errors.push(`relação ${o.from} -${o.type}-> ${o.to} repete outra da carga depois de resolver apelidos`);
      }
      seenRels.add(id);
    });

    if (errors.length > 0) throw new ApiError(422, "Carga inválida", { errors }, "invalid_snapshot");
    return { nodes, relations };
  }

  private async upsertNodes(ctx: Ctx, nodes: NodeFact[]): Promise<Outcome[]> {
    if (nodes.length === 0) return [];
    const res = await ctx.tx.run(
      `MATCH (c:Claim {source: $source, scopeKey: $scopeKey})-[:CLAIMS]->(n:Node)
       WHERE n.key IN $keys
       RETURN n.key AS key, c.evidence AS evidence, c.status AS status, c.state AS state, properties(n) AS props,
              c.props AS claimProps`,
      { ...params(ctx), keys: nodes.map((n) => n.key) },
    );
    // No retrato congelado, as propriedades do nó ficam na afirmação: o nó guarda as da linha principal.
    const existing = new Map(
      res.records.map((r) => {
        const o = r.toObject();
        if (ctx.revision) o.props = o.claimProps ? JSON.parse(o.claimProps as string) : {};
        return [r.get("key") as string, o];
      }),
    );
    const outcomes = nodes.map((n): Outcome => {
      const e = existing.get(n.key);
      const change = { node: { key: n.key, type: n.type }, state: ctx.state, evidence: n.evidence, ...withProps(n.props) };
      if (!e) {
        ctx.changes.push({ change: "created", ...change });
        return "created";
      }
      const before = changedBefore(e as Prev, { ...n, state: ctx.state }, Object.keys(n.props));
      if (!before) return "unchanged";
      ctx.changes.push({ change: "updated", ...change, before });
      return "updated";
    });

    for (const [type, rows] of groupBy(nodes, (n) => n.type)) {
      await ctx.tx.run(
        `UNWIND $rows AS row
         MERGE (n:Node {key: row.key})
         ON CREATE SET n:${type}, n.type = $type, n.createdAt = $receivedAt, n += row.props
         FOREACH (_ IN CASE WHEN $revision IS NULL THEN [1] ELSE [] END | SET n += row.props)
         MERGE (n)<-[:CLAIMS]-(c:Claim {source: $source, scopeKey: $scopeKey})
         ON CREATE SET c.id = randomUUID(), c.firstObservedAt = $observedAt
         SET c.evidence = row.evidence, c.state = $state, c.status = 'current',
             c.observedAt = $observedAt, c.loadId = $loadId, c.revision = $revision,
             c.props = CASE WHEN $revision IS NULL THEN null ELSE row.propsJson END`,
        {
          ...params(ctx),
          type,
          rows: rows.map((r) => ({ ...r, propsJson: JSON.stringify(r.props) })),
          receivedAt: new Date().toISOString(),
        },
      );
    }
    return outcomes;
  }

  private async createReferenced(ctx: Ctx, referenced: Map<string, NodeType>): Promise<number> {
    const byType = groupBy([...referenced], ([, type]) => type);
    for (const [type, entries] of byType) {
      await ctx.tx.run(
        `UNWIND $keys AS key
         CREATE (n:Node:${type} {key: key, type: $type, createdAt: $now})`,
        { type, keys: entries.map(([k]) => k), now: new Date().toISOString() },
      );
    }
    return referenced.size;
  }

  private async upsertRelations(ctx: Ctx, relations: RelationFact[]): Promise<Outcome[]> {
    const outcomes: Outcome[] = [];
    for (const [type, rels] of groupBy(relations, (r) => r.type)) {
      const spec = relationSpec(type);
      const rows = rels.map((r, i) => ({ i, from: r.from, to: r.to, props: r.props, evidence: r.evidence }));
      const identity =
        spec.identityProps.map((p) => `coalesce(r.${p}, '') = coalesce(row.props.${p}, '')`).join(" AND ") || "true";

      const res = await ctx.tx.run(
        `UNWIND $rows AS row
         MATCH (a:Node {key: row.from})-[r:${type} {source: $source, scopeKey: $scopeKey}]->(b:Node {key: row.to})
         WHERE ${identity}
         RETURN row.i AS i, properties(r) AS props`,
        { ...params(ctx), rows },
      );
      const existing = new Map(res.records.map((r) => [r.get("i") as number, r.get("props") as Record<string, unknown>]));

      const toCreate: typeof rows = [];
      const toUpdate: { from: string; to: string; id: string; all: Record<string, unknown> }[] = [];
      for (const row of rows) {
        const e = existing.get(row.i);
        if (!e) {
          toCreate.push(row);
          outcomes.push("created");
          ctx.changes.push({ change: "created", ...relationChange(ctx, type, row) });
          continue;
        }
        const before = changedBefore({ ...e, props: e } as Prev, { ...row, state: ctx.state }, Object.keys(spec.props));
        outcomes.push(before ? "updated" : "unchanged");
        if (before) ctx.changes.push({ change: "updated", ...relationChange(ctx, type, row), before });
        toUpdate.push({
          from: row.from,
          to: row.to,
          id: e.id as string,
          all: {
            ...row.props,
            ...provenance(ctx, row.evidence),
            id: e.id,
            state: ctx.state,
            firstObservedAt: e.firstObservedAt ?? ctx.observedAt,
          },
        });
      }

      if (toCreate.length > 0) {
        await ctx.tx.run(
          `UNWIND $rows AS row
           MATCH (a:Node {key: row.from}) MATCH (b:Node {key: row.to})
           CREATE (a)-[r:${type}]->(b)
           SET r = row.all, r.id = randomUUID()`,
          {
            rows: toCreate.map((row) => ({
              from: row.from,
              to: row.to,
              all: { ...row.props, ...provenance(ctx, row.evidence), state: ctx.state, firstObservedAt: ctx.observedAt },
            })),
          },
        );
      }
      if (toUpdate.length > 0) {
        await ctx.tx.run(
          `UNWIND $rows AS row
           MATCH (:Node {key: row.from})-[r:${type} {id: row.id}]->(:Node {key: row.to})
           SET r = row.all`,
          { rows: toUpdate },
        );
      }
    }
    return outcomes;
  }

  /** Marca como stale as afirmações de nó que a fonte deixou de fazer. Devolve as chaves dos nós. */
  private async staleClaims(ctx: Ctx): Promise<string[]> {
    const res = await ctx.tx.run(
      `MATCH (c:Claim {source: $source, scopeKey: $scopeKey, status: 'current'})-[:CLAIMS]->(n:Node)
       WHERE c.loadId <> $loadId
       SET c.status = 'stale'
       RETURN n.key AS key, n.type AS type, c.evidence AS evidence, c.state AS state`,
      params(ctx),
    );
    for (const r of res.records) {
      ctx.changes.push({
        change: "stale",
        node: { key: r.get("key"), type: r.get("type") },
        state: r.get("state") ?? "observed",
        evidence: r.get("evidence"),
      });
    }
    return res.records.map((r) => r.get("key") as string);
  }

  /** Marca como stale as relações que a fonte deixou de afirmar. Devolve quantas e as pontas delas. */
  private async staleRelations(ctx: Ctx): Promise<{ count: number; keys: string[] }> {
    const out = { count: 0, keys: [] as string[] };
    for (const type of RELATION_TYPE_NAMES) {
      const res = await ctx.tx.run(
        `MATCH (a:Node)-[r:${type} {source: $source, scopeKey: $scopeKey, status: 'current'}]->(b:Node)
         WHERE r.loadId <> $loadId
         SET r.status = 'stale'
         RETURN a.key AS a, b.key AS b, properties(r) AS r`,
        params(ctx),
      );
      out.count += res.records.length;
      for (const r of res.records) {
        const rel = r.get("r") as Record<string, unknown>;
        const identity = relationIdentityOf(type, rel);
        ctx.changes.push({
          change: "stale",
          relation: { type, from: r.get("a"), to: r.get("b"), ...(identity ? { identity } : {}) },
          state: (rel.state as FactState | undefined) ?? "observed",
          evidence: rel.evidence as string,
          ...withProps(relationProps(type, rel)),
        });
        out.keys.push(r.get("a") as string, r.get("b") as string);
      }
    }
    return out;
  }
}

/**
 * `state`: o estado das afirmações da carga (`observed` ou `inferred`). `revision`: o commit, quando a carga é um
 * retrato congelado; null no retrato da linha principal.
 */
type Ctx = {
  tx: ManagedTransaction;
  loadId: string;
  source: string;
  scopeKey: string;
  observedAt: string;
  state: SnapshotState;
  revision: string | null;
  /** O que a carga mudou, na ordem em que foi gravado. */
  changes: FactChange[];
};

/** A afirmação como estava antes da carga. */
type Prev = { evidence: unknown; state: unknown; status: unknown; props: Record<string, unknown> };

/** A mudança numa relação da carga, sem o tipo de mudança. */
function relationChange(ctx: Ctx, type: RelationType, row: { from: string; to: string; props: Record<string, unknown>; evidence: string }) {
  const identity = relationIdentityOf(type, row.props);
  return {
    relation: { type, from: row.from, to: row.to, ...(identity ? { identity } : {}) },
    state: ctx.state as FactState,
    evidence: row.evidence,
    ...withProps(relationProps(type, row.props)),
  };
}

function params(ctx: Ctx) {
  return {
    loadId: ctx.loadId,
    source: ctx.source,
    scopeKey: ctx.scopeKey,
    observedAt: ctx.observedAt,
    state: ctx.state,
    revision: ctx.revision,
  };
}

function scopeId(ctx: Ctx): string {
  return JSON.stringify([ctx.source, ctx.scopeKey]);
}

function provenance(ctx: Ctx, evidence: string) {
  return {
    source: ctx.source,
    scopeKey: ctx.scopeKey,
    evidence,
    status: "current",
    observedAt: ctx.observedAt,
    loadId: ctx.loadId,
    ...(ctx.revision ? { revision: ctx.revision } : {}),
  };
}
