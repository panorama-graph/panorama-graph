import type { ManagedTransaction } from "neo4j-driver";
import type { GraphReader } from "../reader";
import { live, liveNode, nodeRef, visParams } from "./cypher";

type Reads = Pick<GraphReader, "componentKeys" | "componentPaths" | "countComponentsOfKind" | "lineRevisions" | "frozenCommits">;

/** Cada consulta devolve `c` (a chave do componente) e `hops` (o caminho, uma lista de {type, node, rel}). */
const PATHS = {
  // Com os subdomínios. Sem repetir nó no caminho, dois domínios que se apontam não geram caminhos em círculo.
  domain: (maxDepth: number) =>
    `MATCH p = (d:Domain)-[:PART_OF*0..${maxDepth}]->(t:Node {key: $target})
     WHERE all(x IN relationships(p) WHERE ${live("x")})
       AND all(n IN nodes(p) WHERE single(m IN nodes(p) WHERE m = n))
     MATCH (c:Component)-[r1:PART_OF]->(sys:System)-[r2:PART_OF]->(d)
     WHERE ${live("r1")} AND ${live("r2")}
     RETURN c.key AS c,
            [{type: 'PART_OF', node: ${nodeRef("sys")}, rel: properties(r1)},
             {type: 'PART_OF', node: ${nodeRef("d")}, rel: properties(r2)}] +
            [x IN relationships(p) | {type: 'PART_OF', node: ${nodeRef("endNode(x)")}, rel: properties(x)}] AS hops`,
  team: (maxDepth: number) =>
    `MATCH p = (g:Group)-[:PART_OF*0..${maxDepth}]->(t:Node {key: $target})
     WHERE all(x IN relationships(p) WHERE ${live("x")})
     MATCH (c:Component)-[r:OWNED_BY]->(g) WHERE ${live("r")}
     RETURN c.key AS c,
            [{type: 'OWNED_BY', node: ${nodeRef("g")}, rel: properties(r)}] +
            [x IN relationships(p) | {type: 'PART_OF', node: ${nodeRef("endNode(x)")}, rel: properties(x)}] AS hops`,
  // O tipo apontado é o alvo ou um tipo abaixo dele (BFF faz parte de External Service).
  type: (maxDepth: number) =>
    `MATCH p = (t:ComponentType)-[:PART_OF*0..${maxDepth}]->(x:Node {key: $target})
     WHERE all(y IN relationships(p) WHERE ${live("y")})
       AND all(n IN nodes(p) WHERE single(m IN nodes(p) WHERE m = n))
     MATCH (c:Component)-[r:OF_TYPE]->(t) WHERE ${live("r")}
     RETURN c.key AS c,
            [{type: 'OF_TYPE', node: ${nodeRef("t")}, rel: properties(r)}] +
            [y IN relationships(p) | {type: 'PART_OF', node: ${nodeRef("endNode(y)")}, rel: properties(y)}] AS hops`,
  channel: () =>
    `MATCH (c:Component)-[r:COMPOSES]->(t:Node {key: $target}) WHERE ${live("r")}
     RETURN c.key AS c, [{type: 'COMPOSES', node: ${nodeRef("t")}, rel: properties(r)}] AS hops`,
  technology: () =>
    `CALL {
       MATCH (c:Component)-[r:BUILT_WITH]->(t:Node {key: $target}) WHERE ${live("r")}
       RETURN c, [{type: 'BUILT_WITH', node: ${nodeRef("t")}, rel: properties(r)}] AS hops
       UNION ALL
       MATCH (c:Component)-[r:USES_TECHNOLOGY]->(t:Node {key: $target}) WHERE ${live("r")}
       RETURN c, [{type: 'USES_TECHNOLOGY', node: ${nodeRef("t")}, rel: properties(r)}] AS hops
       UNION ALL
       MATCH (c:Component)-[u:USES_RESOURCE]->(res:Resource)-[x:RUNS]->(t:Node {key: $target})
       WHERE ${live("u")} AND ${live("x")}
       RETURN c, [{type: 'USES_RESOURCE', node: ${nodeRef("res")}, rel: properties(u)},
                  {type: 'RUNS', node: ${nodeRef("t")}, rel: properties(x)}] AS hops
       UNION ALL
       MATCH (c:Component)-[u:USES_RESOURCE]->(res:Resource)-[h:HOSTED_ON]->(i:Resource)-[x:RUNS]->(t:Node {key: $target})
       WHERE ${live("u")} AND ${live("h")} AND ${live("x")}
       RETURN c, [{type: 'USES_RESOURCE', node: ${nodeRef("res")}, rel: properties(u)},
                  {type: 'HOSTED_ON', node: ${nodeRef("i")}, rel: properties(h)},
                  {type: 'RUNS', node: ${nodeRef("t")}, rel: properties(x)}] AS hops
     }
     RETURN c.key AS c, hops`,
};

/** Componentes: listagem, filtros por caminho, contagem por kind, retratos da linha principal e congelados. */
export const componentReads = (tx: ManagedTransaction): Reads => ({
  async componentKeys(vis, limit) {
    const res = await tx.run(
      `MATCH (c:Component) WHERE ${liveNode("c", vis)} RETURN c.key AS key ORDER BY key LIMIT ${limit}`,
      { ...visParams(vis) },
    );
    return res.records.map((r) => r.get("key") as string);
  },

  async componentPaths(by, target, vis, maxDepth) {
    const res = await tx.run(PATHS[by](maxDepth), { target, ...visParams(vis) });
    return res.records.map((r) => ({ component: r.get("c"), hops: r.get("hops") }));
  },

  async countComponentsOfKind(kind, vis) {
    const res = await tx.run(
      `MATCH (c:Component) WHERE c.kind = $kind AND ${liveNode("c", vis)} RETURN count(c) AS n`,
      { kind, ...visParams(vis) },
    );
    return res.records[0].get("n") as number;
  },

  async lineRevisions(component) {
    const res = await tx.run(
      `MATCH (s:Scope {revisionOf: $component}) WHERE coalesce(s.frozen, false) = false AND s.commit IS NOT NULL
       RETURN s.commit AS commit, s.version AS version, s.lastObservedAt AS observedAt
       ORDER BY s.lastObservedAt DESC`,
      { component },
    );
    return res.records.map((r) => ({ commit: r.get("commit"), version: r.get("version"), observedAt: r.get("observedAt") }));
  },

  async frozenCommits(component, commits) {
    const res = await tx.run(
      `UNWIND $commits AS c
       MATCH (s:Scope {frozen: true, revisionOf: $component, commit: c})
       RETURN DISTINCT c AS commit`,
      { component, commits },
    );
    return res.records.map((r) => r.get("commit") as string);
  },
});
