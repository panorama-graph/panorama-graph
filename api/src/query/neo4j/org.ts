import type { ManagedTransaction } from "neo4j-driver";
import type { GraphReader } from "../reader";
import { live, liveNode, visParams } from "./cypher";

type Reads = Pick<GraphReader, "rootGroups" | "peopleKeys">;

/** Estrutura organizacional: os grupos raiz e as pessoas. */
export const orgReads = (tx: ManagedTransaction): Reads => ({
  async rootGroups(vis, limit) {
    const res = await tx.run(
      `MATCH (g:Group) WHERE ${liveNode("g", vis)} AND NOT exists { MATCH (g)-[r:PART_OF]->(:Group) WHERE ${live("r")} }
       RETURN g.key AS key ORDER BY key LIMIT ${limit}`,
      { ...visParams(vis) },
    );
    return res.records.map((r) => r.get("key") as string);
  },

  async peopleKeys(filter, vis, limit) {
    const res = await tx.run(
      `MATCH (p:Person) WHERE ${liveNode("p", vis)}
         AND ($text = '' OR toLower(p.key) CONTAINS $text OR toLower(coalesce(p.name, '')) CONTAINS $text)
         AND ($group IS NULL OR exists { MATCH (p)-[r:MEMBER_OF]->(:Group {key: $group}) WHERE ${live("r")} })
       RETURN p.key AS key ORDER BY toLower(coalesce(p.name, p.key)), p.key LIMIT ${limit}`,
      { text: filter.text, group: filter.group, ...visParams(vis) },
    );
    return res.records.map((r) => r.get("key") as string);
  },
});
