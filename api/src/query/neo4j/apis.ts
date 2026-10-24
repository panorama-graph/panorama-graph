import type { ManagedTransaction } from "neo4j-driver";
import type { GraphReader } from "../reader";
import { live, nodeRef, visParams } from "./cypher";

type Reads = Pick<GraphReader, "consumeRows" | "callRows" | "endpointsMatching">;

/** Quem consome e chama as APIs, e os endpoints delas pelo método e caminho. */
export const apiReads = (tx: ManagedTransaction): Reads => ({
  async consumeRows(apis, vis) {
    const res = await tx.run(
      `UNWIND $apis AS a
       MATCH (c:Component)-[r:CONSUMES]->(api:Node {key: a}) WHERE ${live("r")}
       RETURN ${nodeRef("c")} AS consumer, 'CONSUMES' AS type, ${nodeRef("api")} AS node, properties(r) AS rel`,
      { apis, ...visParams(vis) },
    );
    return res.records.map((r) => ({ consumer: r.get("consumer"), type: r.get("type"), node: r.get("node"), rel: r.get("rel") }));
  },

  async callRows(apis, filter, vis) {
    const res = await tx.run(
      `UNWIND $apis AS a
       MATCH (:Node {key: a})-[h:HAS_ENDPOINT]->(e:Endpoint)<-[r:CALLS]-(c:Component)
       WHERE ${live("h")} AND ${live("r")} AND ($endpoint IS NULL OR e.key = $endpoint)
         AND ($consumersOf IS NULL OR exists {
           MATCH (c)-[k:CONSUMES]->(v:Node) WHERE v.key IN $consumersOf AND ${live("k")}
         })
       RETURN ${nodeRef("c")} AS consumer, 'CALLS' AS type, ${nodeRef("e")} AS node, properties(r) AS rel`,
      { apis, endpoint: filter.endpoint, consumersOf: filter.consumersOf, ...visParams(vis) },
    );
    return res.records.map((r) => ({ consumer: r.get("consumer"), type: r.get("type"), node: r.get("node"), rel: r.get("rel") }));
  },

  async endpointsMatching(apis, ref, vis) {
    const res = await tx.run(
      `UNWIND $apis AS a
       MATCH (:Node {key: a})-[h:HAS_ENDPOINT]->(e:Endpoint)
       WHERE ${live("h")}
         AND (toUpper(coalesce(e.method, '') + ' ' + coalesce(e.path, '')) = toUpper($ref)
          OR e.key ENDS WITH '/' + $ref
          OR e.operationId = $ref)
       RETURN DISTINCT e.key AS key`,
      { apis, ref, ...visParams(vis) },
    );
    return res.records.map((r) => r.get("key") as string);
  },
});
