import type { NodeView, OrgNode } from "./types";

/**
 * Cor dos níveis que não são times, pela posição de cima para baixo (`order`). Um nível lateral repete a posição do
 * nível ao lado e fica com a cor dele. Mais níveis que cores: a paleta recomeça.
 */
const PALETTE = ["#1d4ed8", "#7c3aed", "#c2410c", "#0e7490", "#be185d", "#4d7c0f"];
/** Os times têm cor própria, em qualquer posição: são os donos dos componentes. */
const TEAM_COLOR = "#059669";
const NO_LEVEL = { label: "Grupo", color: "#475569", team: false };

export type LevelStyle = { label: string; color: string; team: boolean };

/**
 * Rótulo e cor de cada nível citado na resposta do org_structure. A cor vem da posição entre os níveis que não são
 * times; o rótulo é o nome do nível na organização.
 */
export function levelStyles(levels: NodeView[]): Map<string, LevelStyle> {
  const orders = [...new Set(levels.filter((l) => l.props.team !== true).map((l) => l.props.order as number | undefined))]
    .filter((o): o is number => typeof o === "number")
    .sort((a, b) => a - b);
  return new Map(
    levels.map((l) => {
      const team = l.props.team === true;
      const order = l.props.order as number | undefined;
      const rank = typeof order === "number" ? orders.indexOf(order) : -1;
      const color = team ? TEAM_COLOR : rank >= 0 ? PALETTE[rank % PALETTE.length] : NO_LEVEL.color;
      return [l.key, { label: (l.props.name as string | undefined) ?? l.key.replace(/^level:/, ""), color, team }];
    }),
  );
}

/** Estilo do grupo pelo nível afirmado. Com fontes que discordam, vale o primeiro; o painel mostra todas. */
export function levelOf(g: OrgNode, styles: Map<string, LevelStyle>): LevelStyle {
  const key = g.level[0]?.node.key;
  return (key && styles.get(key)) || NO_LEVEL;
}

/** Um filtro do organograma: um nível da organização, ou "Grupo" para os grupos sem nível afirmado. */
export type LevelFilter = { key: string; label: string; order: number };

/** Chave do filtro dos grupos sem nível. */
export const NO_LEVEL_KEY = "";

/**
 * Um filtro por nível citado nos grupos, de cima para baixo (`order`). Os níveis laterais, na mesma posição, vêm em
 * ordem de quantos grupos têm, e os grupos sem nível ficam num filtro "Grupo" no fim. Nenhum nome vem do código: é o
 * nome do nível na organização.
 */
export function levelFilters(groups: OrgNode[], levels: NodeView[]): LevelFilter[] {
  const count = new Map<string, number>();
  for (const g of groups) {
    const k = filterOf(g);
    count.set(k, (count.get(k) ?? 0) + 1);
  }
  const out: LevelFilter[] = levels
    .filter((l) => count.has(l.key))
    .map((l) => ({ key: l.key, label: (l.props.name as string | undefined) ?? l.key.replace(/^level:/, ""), order: orderOf(l) }));
  if (count.has(NO_LEVEL_KEY)) out.push({ key: NO_LEVEL_KEY, label: NO_LEVEL.label, order: Infinity });
  return out.sort((a, b) => a.order - b.order || count.get(b.key)! - count.get(a.key)! || a.label.localeCompare(b.label, "pt-BR"));
}

/** O filtro do grupo: o primeiro nível afirmado, como no cartão, ou o dos grupos sem nível. */
export function filterOf(g: OrgNode): string {
  return g.level[0]?.node.key ?? NO_LEVEL_KEY;
}

function orderOf(l: NodeView): number {
  return typeof l.props.order === "number" ? l.props.order : Infinity;
}

/** Os grupos do topo até `key`, pela árvore carregada; vazio quando o grupo não está nela. */
export function groupPath(roots: OrgNode[], key: string): OrgNode[] {
  for (const g of roots) {
    if (g.key === key) return [g];
    const below = groupPath(g.groups, key);
    if (below.length > 0) return [g, ...below];
  }
  return [];
}

/**
 * As opções de um filtro, dado o caminho escolhido: os grupos do nível que ficam abaixo do grupo mais fundo do
 * caminho que está num nível de cima (com `order` menor). Sem esse grupo, todos os do nível.
 */
export function filterOptions(all: OrgNode[], filter: LevelFilter, path: OrgNode[], filters: LevelFilter[]): OrgNode[] {
  const orders = new Map(filters.map((f) => [f.key, f.order]));
  const anchor = [...path].reverse().find((g) => (orders.get(filterOf(g)) ?? Infinity) < filter.order);
  const pool = anchor ? descendants(anchor) : all;
  return pool.filter((g) => filterOf(g) === filter.key).sort((a, b) => nameOf(a).localeCompare(nameOf(b), "pt-BR"));
}

function descendants(g: OrgNode): OrgNode[] {
  return g.groups.flatMap((c) => [c, ...descendants(c)]);
}

function nameOf(g: OrgNode): string {
  return (g.props.name as string | undefined) ?? g.key;
}
