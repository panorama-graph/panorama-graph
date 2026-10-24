import type { ManagedTransaction } from "neo4j-driver";
import type { GraphReader } from "../reader";
import { live, liveNode, nodeRef, visParams } from "./cypher";

type Reads = Pick<GraphReader, "dependencyRows" | "libraryLinkRows">;

/** Dependências lógicas entre componentes e o uso das bibliotecas que um componente do grafo gera. */
export const dependencyReads = (tx: ManagedTransaction): Reads => ({
  async dependencyRows(keys, dir, vis) {
    // `x` depende de `y`. Em `out` a chave é de x; em `in`, de y.
    const x = dir === "out" ? "(x:Component {key: k})" : "(x:Component)";
    const y = dir === "in" ? "(y:Component {key: k})" : "(y:Component)";
    const res = await tx.run(
      `UNWIND $keys AS k
       CALL {
         WITH k
         MATCH ${x}-[r1:CONSUMES]->(v:Api)<-[r2:PROVIDES]-${y}
         WHERE ${live("r1")} AND ${live("r2")}
         RETURN x, y, 'CONSUMES' AS kind, v, null AS a, r1, r2
         UNION ALL
         WITH k
         MATCH ${x}-[r1:CALLS]->(v:Endpoint)<-[h:HAS_ENDPOINT]-(a:Api)<-[r2:PROVIDES]-${y}
         WHERE ${live("r1")} AND ${live("h")} AND ${live("r2")}
         RETURN x, y, 'CALLS' AS kind, v, a, r1, r2
         UNION ALL
         WITH k
         MATCH ${x}-[r1:SUBSCRIBES]->(v:Topic)<-[r2:PUBLISHES]-${y}
         WHERE ${live("r1")} AND ${live("r2")}
         RETURN x, y, 'SUBSCRIBES' AS kind, v, null AS a, r1, r2
       }
       WITH x, y, kind, v, a, r1, r2 WHERE x <> y
       RETURN x.key AS from, y.key AS to, kind, ${nodeRef("v")} AS via, CASE WHEN a IS NULL THEN null ELSE ${nodeRef("a")} END AS api,
              CASE WHEN kind = 'CALLS' THEN {method: v.method, path: v.path} ELSE null END AS endpoint,
              type(r1) AS t1, properties(r1) AS r1, type(r2) AS t2, properties(r2) AS r2`,
      { keys, ...visParams(vis) },
    );
    return res.records.map((r) => ({
      from: r.get("from"),
      to: r.get("to"),
      kind: r.get("kind"),
      via: r.get("via"),
      api: r.get("api"),
      endpoint: r.get("endpoint"),
      dependent: { type: r.get("t1"), rel: r.get("r1") },
      provider: { type: r.get("t2"), rel: r.get("r2") },
    }));
  },

  async libraryLinkRows(keys, dir, vis) {
    if (keys.length === 0) return [];
    const pattern =
      dir === "out"
        ? `(a:Component {key: k})-[r:DEPENDS_ON]->(b:Node)<-[p:PRODUCES]-(c:Component)`
        : `(c:Component {key: k})-[p:PRODUCES]->(b:Node)<-[r:DEPENDS_ON]-(a:Component)`;
    const res = await tx.run(
      `UNWIND $keys AS k
       MATCH ${pattern} WHERE a <> c AND ${live("r")} AND ${live("p")} AND ${liveNode("a", vis)}
       RETURN DISTINCT a.key AS user, c.key AS producer, ${nodeRef("b")} AS node, properties(r) AS rel
       ORDER BY user, producer, node.key, rel.source`,
      { keys, ...visParams(vis) },
    );
    return res.records.map((r) => ({ user: r.get("user"), producer: r.get("producer"), node: r.get("node"), rel: r.get("rel") }));
  },
});
