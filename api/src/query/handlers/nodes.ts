import { NODE_TYPE_NAMES, RELATION_TYPES, relationSpec, type NodeType, type RelationType } from "../../model/model";
import { groupEdges, toNodeRef, type RelRow } from "../facts";
import type { Dir, GraphReader } from "../reader";
import { resolveRef } from "../resolveRef";
import { resolveView } from "../view";
import { MAX_LIST, nodeView, type StaleOpt } from "./shared";

const MAX_EDGES_PER_GROUP = 100;

/**
 * Busca lexical de nós de qualquer tipo, sem diferenciar maiúsculas: o texto contido no nome, na chave ou num
 * apelido. Ordem: nome igual ao texto, último segmento da chave (ou de um apelido) igual, nome começando por ele, o resto; no
 * empate, componentes primeiro.
 * Com `referencedOnly`, só os nós que nenhuma fonte declarou (existem só como ponta de uma relação).
 */
export async function nodesFind(r: GraphReader, opts: { text?: string; types?: NodeType[]; referencedOnly?: boolean; limit?: number } & StaleOpt = {}) {
  const text = (opts.text ?? "").trim().toLowerCase();
  const limit = Math.min(Math.max(opts.limit ?? 50, 1), MAX_LIST);
  const s = await resolveView(r, opts);
  const rows = await r.findNodes(
    { text, types: opts.types && opts.types.length > 0 ? opts.types : null, referencedOnly: !!opts.referencedOnly },
    s,
    limit + 1,
  );
  const nodes = rows.map((row) => ({
    ...toNodeRef(row.node),
    status: row.status,
    referenced: row.referenced,
    ...(row.alias ? { matchedAlias: row.alias } : {}),
  }));
  return { count: Math.min(nodes.length, limit), truncated: nodes.length > limit, nodes: nodes.slice(0, limit) };
}

/**
 * Qualquer nó: as afirmações de existência e todas as relações, agrupadas por tipo e direção, cada uma com as
 * afirmações. Cada grupo traz no máximo MAX_EDGES_PER_GROUP relações, com o total (bibliotecas são muitas).
 */
export async function nodeGet(r: GraphReader, ref: string, opts: StaleOpt = {}) {
  const s = await resolveView(r, opts);
  const { key } = await resolveRef(r, ref, NODE_TYPE_NAMES);
  const node = await nodeView(r, key, s);
  const groups = new Map<string, { type: RelationType; direction: Dir; rows: RelRow[] }>();
  for (const row of await r.nodeRelationRows(key, s)) {
    if (!(row.type in RELATION_TYPES)) continue;
    const type = row.type as RelationType;
    const direction: Dir = row.out ? "out" : "in";
    const id = `${type}:${direction}`;
    const g = groups.get(id) ?? { type, direction, rows: [] };
    g.rows.push({ type, node: row.node, rel: row.rel });
    groups.set(id, g);
  }
  const relations = [...groups.values()].map(({ type, direction, rows }) => {
    const all = groupEdges(rows, direction);
    return {
      type,
      direction,
      description: relationSpec(type).description,
      total: all.length,
      ...(all.length > MAX_EDGES_PER_GROUP ? { truncated: true } : {}),
      edges: all.slice(0, MAX_EDGES_PER_GROUP),
    };
  });
  return { node, relations };
}
