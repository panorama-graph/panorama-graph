import type { Vis } from "../view";

/** Parâmetros que todo Cypher com `live` ou `liveNode` recebe. */
export function visParams(v: Vis) {
  return { includeStale: v.includeStale, shown: v.shown, hidden: v.hidden };
}

const scopeId = (v: string) => `(${v}.source + '|' + ${v}.scopeKey)`;

/**
 * Filtro de uma afirmação (relação ou Claim) no retrato da consulta: vigente e não rejeitada por uma pessoa (ou as
 * duas, sob pedido, com `includeStale`) e do retrato certo. Da linha principal, desde que o recorte não a troque por um retrato congelado; congelada, só a do commit
 * implantado no ambiente do recorte. A mesma regra, em JavaScript, é o `visible` de `view.ts`.
 */
export const live = (v: string) =>
  `(((${v}.status = 'current' AND ${v}.rejectedBy IS NULL) OR $includeStale) AND ` +
  `CASE WHEN ${v}.revision IS NULL THEN NOT ${scopeId(v)} IN $hidden ELSE ${scopeId(v)} IN $shown END)`;

/**
 * O mesmo para nós. Na linha principal, a vigência derivada (`status` do nó; sem ela, conta como current). No recorte
 * de um ambiente, o nó vale se alguma afirmação dele, ou alguma relação que chega nele, vale no retrato.
 */
export function liveNode(v: string, vis: Vis): string {
  if (!vis.environment) return `(coalesce(${v}.status, 'current') = 'current' OR $includeStale)`;
  return `(exists { MATCH (lc:Claim)-[:CLAIMS]->(${v}) WHERE ${live("lc")} } OR exists { MATCH (${v})-[lr]-() WHERE ${live("lr")} })`;
}

/** Projeção de uma ponta (`RawNode`). */
export const nodeRef = (v: string) => `{key: ${v}.key, type: ${v}.type, name: ${v}.name, kind: ${v}.kind, criticality: ${v}.criticality, version: ${v}.version}`;
