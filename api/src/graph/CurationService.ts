import type { ManagedTransaction } from "neo4j-driver";
import type { Identity } from "../auth/identity";
import { ensureConstraints } from "../db/constraints";
import type { GraphDb } from "../db/neo4j";
import { ApiError } from "../errors";
import { canonicalScope } from "../ingest/payload";
import { CURATION_SOURCE, RELATION_TYPE_NAMES, relationSpec, type RelationType } from "../model/model";
import { refreshNodeStatus } from "./nodeStatus";
import { resolveKeys } from "./resolve";

type Identifier = string | number | boolean;

/** O fato sobre o qual a pessoa decide: uma relação lógica (tipo, pontas e propriedades de identidade) ou a existência de um nó. */
export type CurationTarget =
  | { relation: { type: RelationType; from: string; to: string; identity?: Record<string, Identifier> }; node?: undefined }
  | { node: string; relation?: undefined };

export type CurationKind = "confirm" | "reject";

/** Uma decisão de uma pessoa sobre um fato inferido, com quem, por quê e quando, e quem a revogou, se for o caso. */
export type Curation = {
  id: string;
  kind: CurationKind;
  target: CurationTarget;
  by: string;
  reason: string;
  at: string;
  /** Quantas afirmações inferidas a decisão tocou: as confirmadas, ou as que saíram do retrato. */
  facts: number;
  revoked?: { by: string; reason: string; at: string };
};

/** Um fato resolvido: as chaves canônicas e, numa relação, todas as propriedades de identidade (vazias como null). */
type Resolved =
  | { kind: "relation"; type: RelationType; from: string; to: string; identity: Record<string, Identifier | null> }
  | { kind: "node"; key: string };

const who = (identity: Identity) => identity.name || identity.subject;

/** As propriedades de identidade da relação ficam na decisão como `id_<propriedade>`, para casar com as afirmações. */
const identityProp = (p: string) => `id_${p}`;

/** Condição que casa duas identidades de relação, cada uma lida por uma expressão por propriedade. */
function identityMatch(type: RelationType, left: (p: string) => string, right: (p: string) => string): string {
  return relationSpec(type).identityProps.map((p) => `coalesce(${left(p)}, '') = coalesce(${right(p)}, '')`).join(" AND ") || "true";
}

const prop = (v: string) => (p: string) => `${v}.${p}`;
const param = (p: string) => `$identity.${p}`;
const decided = (p: string) => `c.${identityProp(p)}`;

/**
 * Curadoria: uma pessoa confirma ou rejeita um fato inferido (uma relação ou a existência de um nó), e pode revogar a
 * decisão. Confirmar cria uma afirmação `confirmed` da fonte `curadoria`, num escopo só dela, que nenhuma carga
 * substitui. Rejeitar tira do retrato as afirmações `inferred` do fato, inclusive as que uma carga trouxer depois
 * (`applyRejections`). Fato observado não se confirma nem se rejeita: corrige-se na fonte. Cada decisão é um nó
 * `:Curation`, auditado.
 */
export class CurationService {
  constructor(private readonly db: GraphDb) {}

  async confirm(target: CurationTarget, reason: string, identity: Identity): Promise<Curation> {
    return this.decide("confirm", target, reason, identity);
  }

  async reject(target: CurationTarget, reason: string, identity: Identity): Promise<Curation> {
    return this.decide("reject", target, reason, identity);
  }

  async revoke(id: string, reason: string, identity: Identity): Promise<Curation> {
    requirePerson(identity);
    await ensureConstraints(this.db);
    return this.db.writeTx(async (tx) => {
      const found = await tx.run(`MATCH (c:Curation {id: $id}) RETURN properties(c) AS c`, { id });
      if (found.records.length === 0) throw new ApiError(404, `Decisão "${id}" não existe`);
      const c = found.records[0].get("c") as Record<string, unknown>;
      if (!c.active) throw new ApiError(409, `A decisão "${id}" já foi revogada`);
      const target = resolvedOf(c);

      if (c.kind === "confirm") {
        const scopeKey = curationScope(id);
        if (target.kind === "relation") {
          await tx.run(
            `MATCH ()-[r:${target.type} {source: $source, scopeKey: $scopeKey}]->() SET r.status = 'stale'`,
            { source: CURATION_SOURCE, scopeKey },
          );
        } else {
          await tx.run(`MATCH (cl:Claim {source: $source, scopeKey: $scopeKey}) SET cl.status = 'stale'`, {
            source: CURATION_SOURCE,
            scopeKey,
          });
        }
      } else if (target.kind === "relation") {
        await tx.run(`MATCH ()-[r:${target.type} {rejectedBy: $id}]->() REMOVE r.rejectedBy, r.rejection`, { id });
      } else {
        await tx.run(`MATCH (cl:Claim {rejectedBy: $id}) REMOVE cl.rejectedBy, cl.rejection`, { id });
      }

      const at = new Date().toISOString();
      const res = await tx.run(
        `MATCH (c:Curation {id: $id})
         SET c.active = false, c.revokedBy = $by, c.revokedBySubject = $subject, c.revokeReason = $reason, c.revokedAt = $at
         RETURN properties(c) AS c`,
        { id, by: who(identity), subject: identity.subject, reason, at },
      );
      await refreshNodeStatus(tx, keysOf(target));
      return toCuration(res.records[0].get("c"));
    });
  }

  private async decide(kind: CurationKind, target: CurationTarget, reason: string, identity: Identity): Promise<Curation> {
    requirePerson(identity);
    await ensureConstraints(this.db);
    return this.db.writeTx(async (tx) => {
      const t = await resolveTarget(tx, target);
      const active = await activeDecision(tx, t);
      if (active) {
        const what = active.kind === "confirm" ? "confirmado" : "rejeitado";
        throw new ApiError(409, `O fato já foi ${what} (decisão ${active.id}): revogue-a antes de decidir de novo`, {
          curation: active.id,
        });
      }

      const facts = await claimsOf(tx, t);
      const current = facts.filter((f) => f.status === "current" && f.revision == null);
      const inferred = current.filter((f) => f.state === "inferred");
      const firm = current.filter((f) => f.state !== "inferred");
      if (kind === "reject" && firm.length > 0) {
        const sources = [...new Set(firm.map((f) => f.source))].join(", ");
        throw new ApiError(409, `O fato é observado (${sources}): não se rejeita, corrige-se na fonte`);
      }
      if (inferred.length === 0) {
        if (firm.length > 0) throw new ApiError(409, "O fato já é observado: não há o que confirmar");
        throw new ApiError(404, "O fato não tem afirmação inferida vigente");
      }

      const id = crypto.randomUUID();
      const at = new Date().toISOString();
      const ref = JSON.stringify({ id, by: who(identity), reason, at });
      const curation: Record<string, unknown> = {
        id,
        kind,
        by: who(identity),
        bySubject: identity.subject,
        byKind: identity.kind,
        reason,
        at,
        ref,
        active: true,
        ...(t.kind === "relation"
          ? {
              relType: t.type,
              from: t.from,
              to: t.to,
              ...Object.fromEntries(Object.entries(t.identity).map(([p, v]) => [identityProp(p), v])),
            }
          : { node: t.key }),
      };

      let touched: number;
      if (kind === "confirm") {
        touched = inferred.length;
        // A afirmação da curadoria repete o que as inferidas afirmavam (a mais recente) e cita a evidência delas.
        const latest = [...inferred].sort((a, b) => String(b.observedAt).localeCompare(String(a.observedAt)))[0];
        const evidence = [...new Set(inferred.map((f) => `${f.source}: ${f.evidence}`))].join("; ");
        const provenance = {
          source: CURATION_SOURCE,
          scopeKey: curationScope(id),
          evidence,
          state: "confirmed",
          status: "current",
          observedAt: at,
          firstObservedAt: at,
          curation: ref,
        };
        if (t.kind === "relation") {
          const spec = relationSpec(t.type);
          const props = Object.fromEntries(Object.keys(spec.props).filter((p) => latest[p] != null).map((p) => [p, latest[p]]));
          await tx.run(
            `MATCH (a:Node {key: $from}), (b:Node {key: $to})
             CREATE (a)-[r:${t.type}]->(b) SET r = $all, r.id = randomUUID()`,
            { from: t.from, to: t.to, all: { ...props, ...provenance } },
          );
        } else {
          await tx.run(
            `MATCH (n:Node {key: $key}) CREATE (n)<-[:CLAIMS]-(c:Claim) SET c = $all, c.id = randomUUID()`,
            { key: t.key, all: provenance },
          );
        }
      } else {
        touched = await this.markRejected(tx, t, id, ref);
      }

      const res = await tx.run(`CREATE (c:Curation) SET c = $props SET c.facts = $facts RETURN properties(c) AS c`, {
        props: curation,
        facts: touched,
      });
      await refreshNodeStatus(tx, keysOf(t));
      return toCuration(res.records[0].get("c"));
    });
  }

  /** Marca como rejeitadas todas as afirmações inferidas do fato, de qualquer vigência. Devolve quantas. */
  private async markRejected(tx: ManagedTransaction, t: Resolved, id: string, ref: string): Promise<number> {
    const res =
      t.kind === "relation"
        ? await tx.run(
            `MATCH (:Node {key: $from})-[r:${t.type} {state: 'inferred'}]->(:Node {key: $to})
             WHERE ${identityMatch(t.type, prop("r"), param)}
             SET r.rejectedBy = $id, r.rejection = $ref RETURN count(r) AS n`,
            { from: t.from, to: t.to, identity: t.identity, id, ref },
          )
        : await tx.run(
            `MATCH (c:Claim {state: 'inferred'})-[:CLAIMS]->(:Node {key: $key})
             SET c.rejectedBy = $id, c.rejection = $ref RETURN count(c) AS n`,
            { key: t.key, id, ref },
          );
    return Number(res.records[0].get("n"));
  }
}

/**
 * Reaplica as rejeições vigentes às afirmações inferidas de uma carga: o que uma pessoa rejeitou não volta ao retrato
 * porque o agente o afirmou de novo. Roda dentro da transação da carga.
 */
export async function applyRejections(tx: ManagedTransaction, loadId: string): Promise<void> {
  const types = await tx.run(
    `MATCH (c:Curation {kind: 'reject', active: true}) WHERE c.relType IS NOT NULL RETURN DISTINCT c.relType AS type`,
  );
  for (const type of types.records.map((r) => r.get("type") as string)) {
    if (!(RELATION_TYPE_NAMES as readonly string[]).includes(type)) continue;
    const t = type as RelationType;
    await tx.run(
      `MATCH (c:Curation {kind: 'reject', active: true, relType: $type})
       MATCH (:Node {key: c.from})-[r:${t} {loadId: $loadId, state: 'inferred'}]->(:Node {key: c.to})
       WHERE ${identityMatch(t, prop("r"), decided)}
       SET r.rejectedBy = c.id, r.rejection = c.ref`,
      { type: t, loadId },
    );
  }
  await tx.run(
    `MATCH (c:Curation {kind: 'reject', active: true}) WHERE c.node IS NOT NULL
     MATCH (cl:Claim {loadId: $loadId, state: 'inferred'})-[:CLAIMS]->(:Node {key: c.node})
     SET cl.rejectedBy = c.id, cl.rejection = c.ref`,
    { loadId },
  );
}

/** Depois de uma união, as decisões sobre o nó que deixou de existir passam a valer para o que ficou. */
export async function moveCurations(tx: ManagedTransaction, from: string, into: string): Promise<void> {
  await tx.run(
    `MATCH (c:Curation) WHERE c.from = $from OR c.to = $from OR c.node = $from
     SET c.from = CASE c.from WHEN $from THEN $into ELSE c.from END,
         c.to = CASE c.to WHEN $from THEN $into ELSE c.to END,
         c.node = CASE c.node WHEN $from THEN $into ELSE c.node END`,
    { from, into },
  );
}

function requirePerson(identity: Identity): void {
  if (identity.kind === "service") throw new ApiError(403, "Só uma pessoa confirma ou rejeita um fato: entre com a sua sessão");
}

/** Cada confirmação tem um escopo só dela: nenhuma carga ou aposentadoria de outro escopo a toca. */
function curationScope(id: string): string {
  return canonicalScope({ curation: id });
}

async function resolveTarget(tx: ManagedTransaction, target: CurationTarget): Promise<Resolved> {
  if (target.node !== undefined) {
    const key = (await resolveKeys(tx, [target.node])).get(target.node);
    if (!key) throw new ApiError(404, `Nó "${target.node}" não existe`);
    return { kind: "node", key };
  }
  const { type, from, to, identity = {} } = target.relation;
  const keys = await resolveKeys(tx, [from, to]);
  for (const k of [from, to]) if (!keys.has(k)) throw new ApiError(404, `Nó "${k}" não existe`);
  const spec = relationSpec(type);
  const extra = Object.keys(identity).filter((p) => !spec.identityProps.includes(p));
  if (extra.length > 0) {
    throw new ApiError(422, `${type} não tem ${extra.join(", ")} na identidade (tem: ${spec.identityProps.join(", ") || "nenhuma"})`);
  }
  return {
    kind: "relation",
    type,
    from: keys.get(from)!,
    to: keys.get(to)!,
    identity: Object.fromEntries(spec.identityProps.map((p) => [p, identity[p] ?? null])),
  };
}

/** Todas as afirmações do fato (relações paralelas ou Claims), de todas as fontes. */
async function claimsOf(tx: ManagedTransaction, t: Resolved): Promise<Record<string, unknown>[]> {
  const res =
    t.kind === "relation"
      ? await tx.run(
          `MATCH (:Node {key: $from})-[r:${t.type}]->(:Node {key: $to})
           WHERE ${identityMatch(t.type, prop("r"), param)}
           RETURN properties(r) AS f`,
          { from: t.from, to: t.to, identity: t.identity },
        )
      : await tx.run(`MATCH (c:Claim)-[:CLAIMS]->(:Node {key: $key}) RETURN properties(c) AS f`, { key: t.key });
  return res.records.map((r) => r.get("f") as Record<string, unknown>);
}

/** A decisão vigente sobre o fato, se há (no máximo uma: decidir de novo exige revogar antes). */
async function activeDecision(tx: ManagedTransaction, t: Resolved): Promise<{ id: string; kind: CurationKind } | null> {
  const res =
    t.kind === "relation"
      ? await tx.run(
          `MATCH (c:Curation {active: true, relType: $type, from: $from, to: $to})
           WHERE ${identityMatch(t.type, decided, param)}
           RETURN c.id AS id, c.kind AS kind LIMIT 1`,
          { type: t.type, from: t.from, to: t.to, identity: t.identity },
        )
      : await tx.run(`MATCH (c:Curation {active: true, node: $key}) RETURN c.id AS id, c.kind AS kind LIMIT 1`, { key: t.key });
  return res.records.length > 0 ? { id: res.records[0].get("id"), kind: res.records[0].get("kind") } : null;
}

function resolvedOf(c: Record<string, unknown>): Resolved {
  if (c.node != null) return { kind: "node", key: c.node as string };
  const type = c.relType as RelationType;
  const identity = Object.fromEntries(
    relationSpec(type).identityProps.map((p) => [p, (c[identityProp(p)] as Identifier | undefined) ?? null]),
  );
  return { kind: "relation", type, from: c.from as string, to: c.to as string, identity };
}

function keysOf(t: Resolved): string[] {
  return t.kind === "relation" ? [t.from, t.to] : [t.key];
}

function toCuration(c: Record<string, unknown>): Curation {
  const t = resolvedOf(c);
  const identity = t.kind === "relation" ? Object.fromEntries(Object.entries(t.identity).filter(([, v]) => v != null)) : {};
  return {
    id: c.id as string,
    kind: c.kind as CurationKind,
    target:
      t.kind === "relation"
        ? {
            relation: {
              type: t.type,
              from: t.from,
              to: t.to,
              ...(Object.keys(identity).length > 0 ? { identity: identity as Record<string, Identifier> } : {}),
            },
          }
        : { node: t.key },
    by: c.by as string,
    reason: c.reason as string,
    at: c.at as string,
    facts: Number(c.facts),
    ...(c.active ? {} : { revoked: { by: c.revokedBy as string, reason: c.revokeReason as string, at: c.revokedAt as string } }),
  };
}
