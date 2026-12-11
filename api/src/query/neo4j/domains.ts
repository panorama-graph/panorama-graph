import type { ManagedTransaction } from "neo4j-driver";
import type { GraphReader } from "../reader";
import { live, liveNode, visParams } from "./cypher";

type Reads = Pick<GraphReader, "domainRows" | "componentDomainRows" | "dependencyPairRows">;

/** O mapa de domínios: a árvore, o domínio de cada componente e as dependências entre componentes, já contadas. */
export const domainReads = (tx: ManagedTransaction): Reads => ({
  async domainRows(vis) {
    const res = await tx.run(
      `MATCH (d:Domain) WHERE ${liveNode("d", vis)}
       OPTIONAL MATCH (d)-[r:PART_OF]->(p:Domain) WHERE ${live("r")} AND ${liveNode("p", vis)}
       RETURN d.key AS key, d.name AS name, [k IN collect(DISTINCT p.key) WHERE k IS NOT NULL] AS parents
       ORDER BY key`,
      { ...visParams(vis) },
    );
    return res.records.map((r) => ({ key: r.get("key"), name: r.get("name") ?? undefined, parents: (r.get("parents") as string[]).sort() }));
  },

  async componentDomainRows(vis) {
    const res = await tx.run(
      `MATCH (c:Component) WHERE ${liveNode("c", vis)}
       OPTIONAL MATCH (c)-[r1:PART_OF]->(:System)-[r2:PART_OF]->(d:Domain) WHERE ${live("r1")} AND ${live("r2")}
       RETURN c.key AS key, c.name AS name, c.kind AS kind, [k IN collect(DISTINCT d.key) WHERE k IS NOT NULL] AS domains
       ORDER BY key`,
      { ...visParams(vis) },
    );
    return res.records.map((r) => ({
      key: r.get("key"),
      name: r.get("name") ?? undefined,
      kind: r.get("kind") ?? undefined,
      domains: (r.get("domains") as string[]).sort(),
    }));
  },

  async dependencyPairRows(vis) {
    // `x` depende de `y`: as mesmas vias do dependencyRows, sem as afirmações, uma linha por par e tipo de via.
    const res = await tx.run(
      `CALL {
         MATCH (x:Component)-[r1:CONSUMES]->(:Api)<-[r2:PROVIDES]-(y:Component)
         WHERE ${live("r1")} AND ${live("r2")}
         RETURN x, y, 'CONSUMES' AS kind
         UNION ALL
         MATCH (x:Component)-[r1:CALLS]->(:Endpoint)<-[h:HAS_ENDPOINT]-(:Api)<-[r2:PROVIDES]-(y:Component)
         WHERE ${live("r1")} AND ${live("h")} AND ${live("r2")}
         RETURN x, y, 'CALLS' AS kind
         UNION ALL
         MATCH (x:Component)-[r1:SUBSCRIBES]->(:Topic)<-[r2:PUBLISHES]-(y:Component)
         WHERE ${live("r1")} AND ${live("r2")}
         RETURN x, y, 'SUBSCRIBES' AS kind
       }
       WITH x, y, kind WHERE x <> y
       RETURN x.key AS from, y.key AS to, collect(DISTINCT kind) AS kinds`,
      { ...visParams(vis) },
    );
    return res.records.map((r) => ({ from: r.get("from"), to: r.get("to"), kinds: (r.get("kinds") as string[]).sort() }));
  },
});
