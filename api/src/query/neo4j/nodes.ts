import type { ManagedTransaction } from "neo4j-driver";
import { partsOf } from "../../graph/parts";
import type { GraphReader } from "../reader";
import { live, liveNode, nodeRef, visParams } from "./cypher";

type Reads = Pick<GraphReader, "routeRows" | "findNodes" | "nodeRelationRows" | "nodePartRows">;

/** Rotas por host, busca de nós e todas as relações de um nó. */
export const nodeReads = (tx: ManagedTransaction): Reads => ({
  async routeRows(host, vis) {
    const res = await tx.run(
      `MATCH (entry:Resource)-[r:ROUTES]->(c:Component)
       WHERE toLower(r.host) = toLower($host) AND ${live("r")}
       RETURN ${nodeRef("entry")} AS entry, ${nodeRef("c")} AS node, properties(r) AS rel`,
      { host, ...visParams(vis) },
    );
    return res.records.map((r) => ({ entry: r.get("entry"), node: r.get("node"), rel: r.get("rel") }));
  },

  nodePartRows: (key) => partsOf(tx, key),

  async findNodes(filter, vis, limit) {
    const res = await tx.run(
      `MATCH (n:Node)
       WHERE ($types IS NULL OR n.type IN $types) AND ${liveNode("n", vis)}
       OPTIONAL MATCH (a:Alias)-[:ALIAS_OF]->(n) WHERE $text <> '' AND toLower(a.key) CONTAINS $text
       WITH n, min(a.key) AS alias
       WHERE $text = '' OR toLower(n.key) CONTAINS $text OR toLower(coalesce(n.name, '')) CONTAINS $text OR alias IS NOT NULL
       WITH n, alias, NOT exists { MATCH (:Claim)-[:CLAIMS]->(n) } AS referenced
       WHERE NOT $referencedOnly OR referenced
       WITH n, alias, referenced,
            CASE
              WHEN $text = '' THEN 3
              WHEN toLower(coalesce(n.name, '')) = $text THEN 0
              WHEN any(k IN [toLower(n.key), toLower(coalesce(alias, ''))] WHERE k ENDS WITH '/' + $text OR k ENDS WITH ':' + $text) THEN 1
              WHEN toLower(coalesce(n.name, '')) STARTS WITH $text THEN 2
              ELSE 3
            END AS rank
       RETURN ${nodeRef("n")} AS node, coalesce(n.status, 'current') AS status, referenced, alias
       ORDER BY rank, CASE n.type WHEN 'Component' THEN 0 ELSE 1 END, size(n.key), n.key
       LIMIT ${limit}`,
      { text: filter.text, types: filter.types, referencedOnly: filter.referencedOnly, ...visParams(vis) },
    );
    return res.records.map((r) => ({ node: r.get("node"), status: r.get("status"), referenced: r.get("referenced"), alias: r.get("alias") }));
  },

  async nodeRelationRows(key, vis) {
    const res = await tx.run(
      `MATCH (a:Node {key: $key})-[r]-(b:Node) WHERE ${live("r")}
       RETURN type(r) AS type, startNode(r) = a AS out, ${nodeRef("b")} AS node, properties(r) AS rel
       ORDER BY type, out DESC, b.key, r.source`,
      { key, ...visParams(vis) },
    );
    return res.records.map((r) => ({ type: r.get("type"), out: r.get("out"), node: r.get("node"), rel: r.get("rel") }));
  },
});
