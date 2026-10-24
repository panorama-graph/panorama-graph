import type { ManagedTransaction } from "neo4j-driver";
import { resolveKeys } from "../../graph/resolve";
import type { GraphReader, RefCandidate } from "../reader";
import { live, liveNode, nodeRef, visParams } from "./cypher";

type Reads = Pick<
  GraphReader,
  | "nodes"
  | "nodeRefs"
  | "relations"
  | "countRelations"
  | "canonicalKeys"
  | "refCandidates"
  | "deploymentsIn"
  | "frozenScopes"
  | "interfaceVersions"
  | "claimSources"
  | "relationSources"
>;

/** Nós, relações, resolução de referências e do retrato, e cobertura: o que todas as ferramentas usam. */
export const graphReads = (tx: ManagedTransaction): Reads => ({
  async nodes(keys) {
    if (keys.length === 0) return [];
    const res = await tx.run(
      `UNWIND $keys AS k
       MATCH (n:Node {key: k})
       RETURN properties(n) AS props,
              [(c:Claim)-[:CLAIMS]->(n) | properties(c)] AS claims,
              [(a:Alias)-[:ALIAS_OF]->(n) | a.key] AS aliases`,
      { keys },
    );
    return res.records.map((r) => ({ props: r.get("props"), claims: r.get("claims"), aliases: r.get("aliases") }));
  },

  async nodeRefs(keys) {
    const res = await tx.run(`UNWIND $keys AS k MATCH (n:Node {key: k}) RETURN ${nodeRef("n")} AS n`, { keys });
    return res.records.map((r) => r.get("n"));
  },

  async relations(keys, type, dir, vis) {
    if (keys.length === 0) return [];
    const pattern = dir === "out" ? `(a:Node {key: k})-[r:${type}]->(b:Node)` : `(a:Node {key: k})<-[r:${type}]-(b:Node)`;
    const res = await tx.run(
      `UNWIND $keys AS k
       MATCH ${pattern} WHERE ${live("r")}
       RETURN k, ${nodeRef("b")} AS node, properties(r) AS rel
       ORDER BY b.key, r.source`,
      { keys, ...visParams(vis) },
    );
    return res.records.map((r) => ({ owner: r.get("k"), node: r.get("node"), rel: r.get("rel") }));
  },

  async countRelations(keys, type, vis) {
    if (keys.length === 0) return new Map();
    const res = await tx.run(
      `UNWIND $keys AS k
       MATCH (:Node {key: k})-[r:${type}]->(b:Node) WHERE ${live("r")}
       RETURN k, count(DISTINCT b) AS n`,
      { keys, ...visParams(vis) },
    );
    return new Map(res.records.map((r) => [r.get("k") as string, r.get("n") as number]));
  },

  canonicalKeys: (refs) => resolveKeys(tx, refs),

  async refCandidates(ref, types, prefixes, limit) {
    const res = await tx.run(
      `CALL {
         MATCH (n:Node) WHERE n.type IN $types AND toLower(n.name) = toLower($ref)
         RETURN n
         UNION
         MATCH (n:Node) WHERE n.type IN $types
           AND (any(p IN $prefixes WHERE n.key = p + ':' + $ref) OR n.key ENDS WITH '/' + $ref OR n.key ENDS WITH ':' + $ref)
         RETURN n
         UNION
         MATCH (a:Alias)-[:ALIAS_OF]->(n:Node) WHERE n.type IN $types
           AND (any(p IN $prefixes WHERE a.key = p + ':' + $ref) OR a.key ENDS WITH '/' + $ref OR a.key ENDS WITH ':' + $ref)
         RETURN n
       }
       RETURN n.key AS key, n.type AS type, n.name AS name, coalesce(n.status, 'current') AS status
       ORDER BY key LIMIT ${limit}`,
      { ref, types, prefixes },
    );
    return res.records.map((r) => r.toObject() as RefCandidate);
  },

  async deploymentsIn(environment) {
    const res = await tx.run(
      `MATCH (c:Component)-[d:DEPLOYED_IN]->(:Node {key: $env}) WHERE d.status = 'current' AND d.rejectedBy IS NULL
       RETURN c.key AS component, d.version AS version, d.commit AS commit ORDER BY component, version`,
      { env: environment },
    );
    return res.records.map((r) => ({ component: r.get("component"), version: r.get("version"), commit: r.get("commit") }));
  },

  async frozenScopes(pairs) {
    if (pairs.length === 0) return [];
    const res = await tx.run(
      `UNWIND $pairs AS p
       MATCH (s:Scope {frozen: true, revisionOf: p.component, commit: p.commit})
       RETURN s.source AS source, s.scopeKey AS scopeKey, s.revisionOf AS component`,
      { pairs },
    );
    return res.records.map((r) => ({ source: r.get("source"), scopeKey: r.get("scopeKey"), component: r.get("component") }));
  },

  async interfaceVersions(prefix, vis, key) {
    const res = await tx.run(
      `MATCH (n:Node) WHERE n.type IN ['Api', 'Topic'] AND n.key STARTS WITH $prefix AND (${liveNode("n", vis)} OR n.key = $key)
       RETURN n.key AS key, n.version AS version`,
      { prefix, key: key ?? null, ...visParams(vis) },
    );
    return res.records.map((r) => ({ key: r.get("key"), version: r.get("version") }));
  },

  async claimSources(types) {
    const res = await tx.run(
      `MATCH (c:Claim {status: 'current'})-[:CLAIMS]->(n:Node) WHERE n.type IN $types AND c.revision IS NULL AND c.rejectedBy IS NULL
       RETURN c.source AS source, collect(DISTINCT c.scopeKey) AS scopes, max(c.observedAt) AS last`,
      { types },
    );
    return res.records.map((r) => ({ source: r.get("source"), scopes: r.get("scopes"), last: r.get("last") }));
  },

  async relationSources(type) {
    const res = await tx.run(
      `MATCH ()-[r:${type} {status: 'current'}]->() WHERE r.revision IS NULL AND r.rejectedBy IS NULL
       RETURN r.source AS source, collect(DISTINCT r.scopeKey) AS scopes, max(r.observedAt) AS last`,
    );
    return res.records.map((r) => ({ source: r.get("source"), scopes: r.get("scopes"), last: r.get("last") }));
  },
});
