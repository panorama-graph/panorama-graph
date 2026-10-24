import type { ManagedTransaction } from "neo4j-driver";
import type { GraphReader, ScopeRow } from "../reader";
import { nodeRef } from "./cypher";

type Reads = Pick<
  GraphReader,
  "scopeRows" | "loadRows" | "nodeCountRows" | "loadedSourceRows" | "repeatedRelationRows" | "multiTargetRows"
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

  async loadRows(source, limit) {
    const res = await tx.run(
      `MATCH (l:Load) WHERE $source IS NULL OR l.source = $source
       RETURN properties(l) AS l ORDER BY l.receivedAt DESC, l.observedAt DESC LIMIT ${limit}`,
      { source },
    );
    return res.records.map((r) => r.get("l") as Record<string, unknown>);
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
