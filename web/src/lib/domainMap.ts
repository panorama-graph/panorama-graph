import type { DomainMap, DomainMapItem, DomainMapLink } from "./types";
import { displayName } from "./nodes";

/**
 * Direção das dependências num recorte por domínio: todas, só as de entrada (quem está fora depende do recorte), só
 * as de saída (o recorte depende de quem está fora) ou só as de dentro. Na URL, `?direcao=`.
 */
export type Direction = "" | "entrada" | "saida" | "interno";

export const DIRECTIONS: { id: Direction; label: string; hint: string }[] = [
  { id: "", label: "Tudo", hint: "Todas as dependências" },
  { id: "entrada", label: "Entrada", hint: "Quem está fora depende do que está dentro" },
  { id: "saida", label: "Saída", hint: "O que está dentro depende de quem está fora" },
  { id: "interno", label: "Interno", hint: "Só as dependências entre o que está dentro" },
];

export const parseDirection = (v: string): Direction => (DIRECTIONS.some((d) => d.id === v) ? (v as Direction) : "");

/** A ligação passa na direção? `inside` diz se cada ponta está dentro do recorte. */
export function passes(direction: Direction, fromInside: boolean, toInside: boolean): boolean {
  switch (direction) {
    case "entrada":
      return !fromInside && toInside;
    case "saida":
      return fromInside && !toInside;
    case "interno":
      return fromInside && toInside;
    default:
      return true;
  }
}

/** Os blocos e as ligações na direção: os de dentro ficam sempre; os de fora, só com alguma ligação que passou. */
export function filterMap(map: DomainMap, direction: Direction): { items: DomainMapItem[]; links: DomainMapLink[] } {
  const inside = new Set(map.items.filter((i) => !i.outside).map((i) => i.key));
  const links = map.links.filter((l) => passes(direction, inside.has(l.from), inside.has(l.to)));
  const linked = new Set(links.flatMap((l) => [l.from, l.to]));
  return { items: map.items.filter((i) => !i.outside || linked.has(i.key)), links };
}

type Domain = DomainMap["domains"][number];

/** Do topo até o domínio, pelo `parent`. */
export function pathOf(domains: Domain[], key: string): string[] {
  const byKey = new Map(domains.map((d) => [d.key, d]));
  const path: string[] = [];
  for (let k: string | undefined = key; k && byKey.has(k) && !path.includes(k); k = byKey.get(k)!.parent) path.unshift(k);
  return path;
}

/** Um filtro da visão geral: um nível de domínio do grafo, ou os domínios sem nível, pela posição na árvore. */
export type DomainFilter = { key: string; label: string; order: number };

/**
 * Os domínios sem nível afirmado: "Domínio" no topo e "Subdomínio" abaixo, depois dos níveis do grafo. As chaves
 * não colidem com as dos níveis, que têm prefixo.
 */
export const NO_LEVEL = {
  top: { key: "", label: "Domínio", order: Number.MAX_SAFE_INTEGER - 1 },
  sub: { key: "sub", label: "Subdomínio", order: Number.MAX_SAFE_INTEGER },
} as const;

/** O filtro do domínio: o nível afirmado ou, sem ele, o dos sem nível pela posição. */
export function filterOf(d: { level?: string; depth?: number }): string {
  return d.level ?? ((d.depth ?? 1) <= 1 ? NO_LEVEL.top.key : NO_LEVEL.sub.key);
}

/**
 * Um filtro por nível citado nos domínios, de cima para baixo (`order`); na mesma posição, o que tem mais domínios.
 * Nenhum nome vem do código, a não ser o dos domínios sem nível.
 */
export function domainFilters(map: Pick<DomainMap, "domains" | "levels">): DomainFilter[] {
  const count = new Map<string, number>();
  for (const d of map.domains) count.set(filterOf(d), (count.get(filterOf(d)) ?? 0) + 1);
  const out: DomainFilter[] = map.levels
    .filter((l) => count.has(l.key))
    .map((l) => ({ key: l.key, label: l.name ?? l.key.replace(/^domain-level:/, ""), order: l.order ?? Number.MAX_SAFE_INTEGER - 2 }));
  for (const n of [NO_LEVEL.top, NO_LEVEL.sub]) if (count.has(n.key)) out.push({ ...n });
  return out.sort((a, b) => a.order - b.order || count.get(b.key)! - count.get(a.key)! || a.label.localeCompare(b.label, "pt-BR"));
}

/** O nome do nível de um domínio (ou do bloco de domínio), como o filtro o mostra. */
export function levelLabel(levels: DomainMap["levels"], d: { level?: string; depth?: number }): string {
  const key = filterOf(d);
  const level = levels.find((l) => l.key === key);
  if (level) return level.name ?? key.replace(/^domain-level:/, "");
  return key === NO_LEVEL.sub.key ? NO_LEVEL.sub.label : NO_LEVEL.top.label;
}

/**
 * As opções de um filtro, dado o caminho escolhido: os domínios do nível que ficam abaixo do domínio mais fundo do
 * caminho que está num nível de cima (com `order` menor). Sem esse domínio, todos os do nível.
 */
export function filterOptions(domains: Domain[], filter: DomainFilter, path: string[], filters: DomainFilter[]): Domain[] {
  const orders = new Map(filters.map((f) => [f.key, f.order]));
  const byKey = new Map(domains.map((d) => [d.key, d]));
  const anchor = [...path].reverse().find((k) => byKey.has(k) && (orders.get(filterOf(byKey.get(k)!)) ?? Infinity) < filter.order);
  return domains
    .filter((d) => filterOf(d) === filter.key && (!anchor || (d.key !== anchor && pathOf(domains, d.key).includes(anchor))))
    .sort((a, b) => displayName(a).localeCompare(displayName(b), "pt-BR"));
}

/** Nome do bloco: o do nó ou, nos sem domínio, o que ele junta. */
export function itemName(i: DomainMapItem): string {
  if (i.key === "unassigned:none") return "Sem domínio";
  if (i.key === "unassigned:many") return "Em mais de um domínio";
  return displayName(i);
}

/** Nome do nível de um bloco de domínio, com o nome que a organização usa. */
export function itemLevel(i: DomainMapItem, levels: DomainMap["levels"]): string | undefined {
  return i.type === "Domain" ? levelLabel(levels, i) : undefined;
}

/**
 * Legenda do bloco: dentro do recorte, quantos componentes ele tem (o tipo, no componente); fora, o nível, que pode
 * ser outro que o dos blocos de dentro.
 */
export function itemCaption(i: DomainMapItem, levels: DomainMap["levels"]): string {
  if (i.type === "Component") return i.kind ?? "componente";
  if (i.outside && i.type === "Domain") return `fora · ${(itemLevel(i, levels) ?? "domínio").toLowerCase()}`;
  return `${i.components} componente${i.components === 1 ? "" : "s"}`;
}

/** Rótulo da ligação no desenho: só o total. O detalhe (por API e por evento) fica na dica e na janela da seta. */
export const linkLabel = (l: DomainMapLink): string => String(l.dependencies);

/** A dica da ligação: o total, por API e por evento. */
export function linkHint(l: DomainMapLink): string {
  const total = l.dependencies === 1 ? "1 dependência" : `${l.dependencies} dependências`;
  return `${total}: ${l.api} por API, ${l.events} por evento. Clique para ver os pares.`;
}

/** Um bloco no desenho: o item da API, o nome e a legenda. */
export type MapBlock = { key: string; name: string; caption: string; item: DomainMapItem };

/** O que o mapa desenha na direção escolhida: os blocos, com nome e legenda, e as ligações, pela chave `de->para`. */
export function mapSelection(map: DomainMap, direction: Direction): { blocks: MapBlock[]; links: Map<string, DomainMapLink> } {
  const { items, links } = filterMap(map, direction);
  return {
    blocks: items.map((i) => ({ key: i.key, name: itemName(i), caption: itemCaption(i, map.levels), item: i })),
    links: new Map(links.map((l) => [`${l.from}->${l.to}`, l])),
  };
}

/** Tamanho do bloco no mapa, em px. */
export const BLOCK = { width: 200, height: 56 };

export type MapPosition = { key: string; x: number; y: number };
export type MapLayout = { positions: Map<string, MapPosition>; contour?: { x: number; y: number; width: number; height: number } };

const GAP = { x: 40, y: 44 };
const CONTOUR_PAD = { side: 32, top: 44, bottom: 32 };

/**
 * Posições do mapa. O desenho em camadas não serve: entre domínios quase todo par tem ligação, nos dois sentidos.
 * Os blocos de dentro ficam num círculo (até 16) ou numa grade, e, num recorte, dentro do contorno; os de fora ficam
 * em colunas: à esquerda quem só depende do recorte (entrada), à direita os demais (de quem o recorte depende).
 */
export function mapLayout(items: { key: string; outside: boolean }[], links: { from: string; to: string }[], focused: boolean): MapLayout {
  const positions = new Map<string, MapPosition>();
  const inside = items.filter((i) => !i.outside);
  const step = { x: BLOCK.width + GAP.x, y: BLOCK.height + GAP.y };

  if (inside.length <= 16) {
    // Elipse mais larga que alta, com espaço para um bloco por arco.
    const n = inside.length;
    const r = n <= 1 ? 0 : Math.max(140, (n * step.x) / (2 * Math.PI) / 1.4);
    inside.forEach((it, i) => {
      const a = -Math.PI / 2 + (2 * Math.PI * i) / Math.max(n, 1);
      positions.set(it.key, { key: it.key, x: Math.round(r * 1.6 * Math.cos(a)), y: Math.round(r * Math.sin(a)) });
    });
  } else {
    const cols = Math.ceil(Math.sqrt(inside.length * 1.6));
    inside.forEach((it, i) => positions.set(it.key, { key: it.key, x: (i % cols) * step.x, y: Math.floor(i / cols) * step.y }));
  }

  const xs = [...positions.values()].map((p) => p.x);
  const ys = [...positions.values()].map((p) => p.y);
  const box = xs.length
    ? { left: Math.min(...xs), right: Math.max(...xs) + BLOCK.width, top: Math.min(...ys), bottom: Math.max(...ys) + BLOCK.height }
    : { left: 0, right: BLOCK.width, top: 0, bottom: BLOCK.height };
  const contour = focused && inside.length > 0
    ? { x: box.left - CONTOUR_PAD.side, y: box.top - CONTOUR_PAD.top, width: box.right - box.left + 2 * CONTOUR_PAD.side, height: box.bottom - box.top + CONTOUR_PAD.top + CONTOUR_PAD.bottom }
    : undefined;

  const insideKeys = new Set(inside.map((i) => i.key));
  const outside = items.filter((i) => i.outside);
  const left = outside.filter((o) => links.some((l) => l.from === o.key && insideKeys.has(l.to)) && !links.some((l) => l.to === o.key && insideKeys.has(l.from)));
  const right = outside.filter((o) => !left.includes(o));
  const column = (list: typeof outside, x: number) => {
    const height = list.length * step.y - GAP.y;
    const top = (box.top + box.bottom) / 2 - height / 2;
    list.forEach((o, i) => positions.set(o.key, { key: o.key, x, y: Math.round(top + i * step.y) }));
  };
  const margin = (contour ? CONTOUR_PAD.side : 0) + 160;
  column(left, box.left - margin - BLOCK.width);
  column(right, box.right + margin);
  return { positions, ...(contour ? { contour } : {}) };
}

/**
 * Caminho da seta entre dois blocos (centros `a` e `b`): uma curva que sai sempre para o mesmo lado do sentido, para
 * as setas de ida e de volta não se sobreporem, cortada na borda dos blocos. Devolve o caminho SVG e o meio da curva.
 */
export function curvedPath(a: { x: number; y: number }, b: { x: number; y: number }): { path: string; mid: { x: number; y: number } } {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len = Math.hypot(dx, dy) || 1;
  const bend = Math.min(60, len * 0.15);
  const c = { x: (a.x + b.x) / 2 - (dy / len) * bend, y: (a.y + b.y) / 2 + (dx / len) * bend };
  const edge = (from: { x: number; y: number }, toward: { x: number; y: number }) => {
    const [ux, uy] = [toward.x - from.x, toward.y - from.y];
    const t = Math.min((BLOCK.width / 2 + 4) / Math.abs(ux || 1e-9), (BLOCK.height / 2 + 4) / Math.abs(uy || 1e-9));
    return { x: from.x + ux * Math.min(t, 1), y: from.y + uy * Math.min(t, 1) };
  };
  const s = edge(a, c);
  const e = edge(b, c);
  const mid = { x: (s.x + 2 * c.x + e.x) / 4, y: (s.y + 2 * c.y + e.y) / 4 };
  return { path: `M${s.x},${s.y} Q${c.x},${c.y} ${e.x},${e.y}`, mid };
}
