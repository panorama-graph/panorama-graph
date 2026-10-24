import type { ManagedTransaction } from "neo4j-driver";
import type { GraphReader, ScopeRow } from "../reader";
import { nodeRef } from "./cypher";

type Reads = Pick<
  GraphReader,
  | "scopeRows"
  | "loadRows"
  | "loadRow"
  | "previousLoadRow"
  | "nodeStatusRows"
  | "nodeScopeRows"
  | "scopeSourceRows"
  | "scopeContentRows"
  | "activeCurationRows"
  | "nodeCountRows"
  | "loadedSourceRows"
  | "repeatedRelationRows"
  | "multiTargetRows"
>;

/** A relação toca o nó `$key`, quando há. */
const touches = "($key IS NULL OR a.key = $key OR b.key = $key)";

/** Fontes, cargas e contagens, e onde as fontes discordam. Leem a linha principal, sem o recorte de um ambiente. */
export const sourceReads = (tx: ManagedTransaction): Reads => ({
  async scopeRows(source) {
    const res = await tx.run(
      `MATCH (s:Scope) WHERE s.lastObservedAt IS NOT NULL AND ($source IS NULL OR s.source = $source)
       OPTIONAL MATCH (l:Load {id: s.lastLoadId})
       RETURN s.source AS source, s.scopeKey AS scopeKey, s.lastObservedAt AS lastObservedAt,
              l.receivedAt AS receivedAt, l.counts AS counts, l.retiredBy AS retiredBy, l.reason AS reason,
              s.revisionOf AS revisionOf, s.commit AS commit, s.version AS version, coalesce(s.frozen, false) AS frozen,
              s.producer AS producer, s.producerVersion AS producerVersion, coalesce(s.state, 'observed') AS state
       ORDER BY source, scopeKey`,
      { source },
    );
    return res.records.map((r) => r.toObject() as ScopeRow);
  },

  async loadRows(source, limit, changedOnly) {
    // As contagens ficam em JSON na carga (inclusive nas anteriores ao registro das mudanças): mudou quem tem alguma
    // contagem de created, updated ou stale acima de zero.
    const res = await tx.run(
      `MATCH (l:Load) WHERE ($source IS NULL OR l.source = $source)
         AND (NOT $changedOnly OR l.counts =~ '.*"(created|updated|stale)":[1-9].*')
       RETURN l {.*, changes: null} AS l ORDER BY l.receivedAt DESC, l.observedAt DESC LIMIT ${limit}`,
      { source, changedOnly },
    );
    return res.records.map((r) => r.get("l") as Record<string, unknown>);
  },

  async loadRow(id) {
    const res = await tx.run(`MATCH (l:Load {id: $id}) RETURN properties(l) AS l`, { id });
    return res.records.length > 0 ? (res.records[0].get("l") as Record<string, unknown>) : null;
  },

  async previousLoadRow(source, scopeKey, before) {
    const res = await tx.run(
      `MATCH (l:Load {source: $source, scopeKey: $scopeKey}) WHERE l.receivedAt < $before
       RETURN l.id AS id, l.observedAt AS observedAt, l.receivedAt AS receivedAt ORDER BY l.receivedAt DESC LIMIT 1`,
      { source, scopeKey, before },
    );
    return res.records.length > 0 ? (res.records[0].toObject() as { id: string; observedAt: string; receivedAt: string }) : null;
  },

  async nodeScopeRows(key) {
    const res = await tx.run(
      `MATCH (n:Node {key: $key})
       CALL (n) {
         MATCH (c:Claim {status: 'current'})-[:CLAIMS]->(n) WHERE c.revision IS NULL AND c.rejectedBy IS NULL
         RETURN c.scopeKey AS scopeKey, c.source AS source, 1 AS node, 0 AS rel
         UNION ALL
         MATCH (n)-[r]-(:Node) WHERE r.status = 'current' AND r.revision IS NULL AND r.rejectedBy IS NULL
         RETURN r.scopeKey AS scopeKey, r.source AS source, 0 AS node, 1 AS rel
       }
       RETURN scopeKey, source, sum(node) > 0 AS node, sum(rel) AS relations ORDER BY scopeKey, source`,
      { key },
    );
    return res.records.map((r) => r.toObject() as { scopeKey: string; source: string; node: boolean; relations: number });
  },

  async scopeSourceRows(scopeKeys) {
    const res = await tx.run(
      `MATCH (s:Scope) WHERE s.scopeKey IN $scopeKeys AND s.lastObservedAt IS NOT NULL
       RETURN s.scopeKey AS scopeKey, s.source AS source, s.lastObservedAt AS lastObservedAt ORDER BY scopeKey, source`,
      { scopeKeys },
    );
    return res.records.map((r) => r.toObject() as { scopeKey: string; source: string; lastObservedAt: string });
  },

  async scopeContentRows(scopeKeys, except, sample) {
    const res = await tx.run(
      `UNWIND $scopeKeys AS sk
       CALL (sk) {
         MATCH (c:Claim {scopeKey: sk, status: 'current'})-[:CLAIMS]->(m:Node) WHERE c.revision IS NULL
         RETURN m
         UNION
         MATCH (a:Node)-[r]->(b:Node) WHERE r.scopeKey = sk AND r.status = 'current' AND r.revision IS NULL
         UNWIND [a, b] AS m
         RETURN m
       }
       WITH sk, m WHERE m.key <> $except
       WITH sk, m.type AS type, collect(DISTINCT m) AS ms
       RETURN sk AS scopeKey, type, size(ms) AS count, [x IN ms[0..${sample}] | ${nodeRef("x")}] AS nodes
       ORDER BY scopeKey, count DESC, type`,
      { scopeKeys, except },
    );
    return res.records.map((r) => r.toObject() as { scopeKey: string; type: string; count: number; nodes: Record<string, unknown>[] });
  },

  async nodeStatusRows(keys) {
    const res = await tx.run(
      `UNWIND $keys AS k MATCH (n:Node {key: k}) RETURN ${nodeRef("n")} AS node, coalesce(n.status, 'current') AS status`,
      { keys },
    );
    return res.records.map((r) => ({ node: r.get("node"), status: r.get("status") }));
  },

  async activeCurationRows(keys) {
    const res = await tx.run(
      `MATCH (c:Curation {active: true}) WHERE c.node IN $keys OR c.from IN $keys OR c.to IN $keys RETURN properties(c) AS c`,
      { keys },
    );
    return res.records.map((r) => {
      const c = r.get("c") as Record<string, unknown>;
      // As propriedades de identidade da relação ficam na decisão como `id_<propriedade>`.
      const identity = Object.fromEntries(
        Object.entries(c).filter(([k, v]) => k.startsWith("id_") && v != null).map(([k, v]) => [k.slice(3), v]),
      );
      return {
        id: c.id as string,
        kind: c.kind as "confirm" | "reject",
        by: c.by as string,
        reason: c.reason as string,
        at: c.at as string,
        node: (c.node as string | undefined) ?? null,
        relation: c.relType ? { type: c.relType as string, from: c.from as string, to: c.to as string, identity } : null,
      };
    });
  },

  async nodeCountRows() {
    const res = await tx.run(
      `MATCH (n:Node) RETURN n.type AS type, coalesce(n.status, 'current') AS status, count(n) AS n ORDER BY type`,
    );
    return res.records.map((r) => ({ type: r.get("type"), status: r.get("status"), n: r.get("n") }));
  },

  async loadedSourceRows() {
    const res = await tx.run(
      `MATCH (s:Scope) WHERE s.lastObservedAt IS NOT NULL AND coalesce(s.frozen, false) = false
       RETURN s.source AS source, count(s) AS scopes, max(s.lastObservedAt) AS last ORDER BY source`,
    );
    return res.records.map((r) => ({ source: r.get("source"), scopes: r.get("scopes"), lastObservedAt: r.get("last") }));
  },

  async repeatedRelationRows(type, identityProps, key) {
    const res = await tx.run(
      `MATCH (a:Node)-[r:${type} {status: 'current'}]->(b:Node) WHERE r.revision IS NULL AND r.rejectedBy IS NULL AND ${touches}
       WITH a, b, [p IN $identity | r[p]] AS ident, collect(properties(r)) AS rels
       WHERE size(rels) > 1
       RETURN ${nodeRef("a")} AS from, ${nodeRef("b")} AS node, rels ORDER BY a.key, b.key`,
      { key, identity: identityProps },
    );
    return res.records.map((r) => ({ from: r.get("from"), node: r.get("node"), rels: r.get("rels") }));
  },

  async multiTargetRows(type, fromTypes, key) {
    const res = await tx.run(
      `MATCH (a:Node)-[r:${type} {status: 'current'}]->(b:Node) WHERE r.revision IS NULL AND r.rejectedBy IS NULL AND a.type IN $fromTypes AND ${touches}
       WITH a, collect(DISTINCT b.key) AS targets, collect({node: ${nodeRef("b")}, rel: properties(r)}) AS rows
       WHERE size(targets) > 1
       RETURN ${nodeRef("a")} AS from, rows ORDER BY a.key`,
      { key, fromTypes },
    );
    return res.records.map((r) => ({ from: r.get("from"), rows: r.get("rows") }));
  },
});
