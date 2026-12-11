import type { GraphReader } from "../reader";
import { resolveRef } from "../resolveRef";
import { resolveView } from "../view";
import { MAX_DEPTH, type StaleOpt } from "./shared";

/** Quantos pares de componentes cada ligação lista; a contagem é sempre a de todos. */
export const MAX_LINK_PAIRS = 50;

/** Bloco dos componentes sem domínio, e dos que estão em domínios sem ancestral comum. */
export const UNASSIGNED = { none: "unassigned:none", many: "unassigned:many" } as const;

type ItemType = "Domain" | "Component" | "Unassigned";
type Item = { key: string; type: ItemType; name?: string; kind?: string; level?: string; depth?: number; outside: boolean; components: number };
type Link = { from: string; to: string; dependencies: number; api: number; events: number; pairs: { from: string; to: string; via: string[] }[]; pairsTruncated?: boolean };

/**
 * Mapa de domínios: a árvore (PART_OF entre domínios, com o nível de cada um, AT_LEVEL) e as dependências entre componentes
 * contadas entre blocos. Sem `domain`, os blocos são os domínios do topo; com `domain`, o que está dentro dele (os
 * subdomínios e os componentes ligados direto a ele) e, de fora, só os blocos com ligação: o domínio mais alto que
 * não contém o recorte. O componente fica no domínio do seu sistema; em mais de um, no ancestral comum deles, ou no
 * bloco `unassigned:many` quando não há; sem domínio, no `unassigned:none`. `team` conta só os componentes do time
 * (com os subgrupos) e as ligações em que um dos lados é do time.
 */
export async function domainMap(
  r: GraphReader,
  opts: { domain?: string; team?: string; environment?: string } & StaleOpt = {},
) {
  const s = await resolveView(r, opts);
  const [domainRows, componentRows, pairRows] = await Promise.all([r.domainRows(s), r.componentDomainRows(s), r.dependencyPairRows(s)]);

  // A árvore: o pai é o primeiro domínio afirmado (dois pais são divergência, em fact_divergences). Ciclo vira raiz.
  const byKey = new Map(domainRows.map((d) => [d.key, d]));
  // O nível do domínio: com fontes que discordam, o primeiro (a divergência aparece no node_get).
  const levelOf = new Map(domainRows.map((d) => [d.key, d.levels[0]?.key]));
  const parentOf = new Map(domainRows.map((d) => [d.key, d.parents.find((p) => byKey.has(p) && p !== d.key)]));
  const pathCache = new Map<string, string[]>();
  const pathOf = (key: string): string[] => {
    const known = pathCache.get(key);
    if (known) return known;
    const up: string[] = [];
    const seen = new Set<string>();
    for (let k: string | undefined = key; k && !seen.has(k); k = parentOf.get(k)) {
      seen.add(k);
      up.unshift(k);
    }
    // Num ciclo, o caminho para onde ele se repetiria: o domínio vira raiz do que vem abaixo.
    pathCache.set(key, up);
    return up;
  };

  const team = opts.team ? (await resolveRef(r, opts.team, ["Group"])).key : null;
  const ofTeam = team ? new Set((await r.componentPaths("team", team, s, MAX_DEPTH)).map((p) => p.component)) : null;
  const focus = opts.domain ? (await resolveRef(r, opts.domain, ["Domain"])).key : null;
  const focusPath = focus ? pathOf(focus) : [];

  // O lugar de cada componente: o domínio (ou o ancestral comum dos que ele tem) ou um dos blocos sem domínio.
  const homeOf = new Map<string, string>();
  const component = new Map(componentRows.map((c) => [c.key, c]));
  for (const c of componentRows) {
    const paths = c.domains.filter((d) => byKey.has(d)).map(pathOf);
    if (paths.length === 0) {
      homeOf.set(c.key, UNASSIGNED.none);
      continue;
    }
    let common = paths[0];
    for (const p of paths.slice(1)) {
      let i = 0;
      while (i < common.length && i < p.length && common[i] === p[i]) i++;
      common = common.slice(0, i);
    }
    homeOf.set(c.key, common.length > 0 ? common[common.length - 1] : UNASSIGNED.many);
  }

  // O bloco em que um componente aparece nesta visão, e se ele está fora do recorte.
  const blockOf = (key: string): { key: string; outside: boolean } => {
    const home = homeOf.get(key) ?? UNASSIGNED.none;
    if (!byKey.has(home)) return { key: home, outside: focus !== null };
    const path = pathOf(home);
    if (!focus) return { key: path[0], outside: false };
    const at = path.indexOf(focus);
    if (at >= 0) return { key: at === path.length - 1 ? key : path[at + 1], outside: false };
    let i = 0;
    while (i < path.length && i < focusPath.length && path[i] === focusPath[i]) i++;
    return { key: path[i], outside: true };
  };

  // Componentes por domínio (com os de baixo), só os do time quando há time.
  const counted = componentRows.filter((c) => !ofTeam || ofTeam.has(c.key));
  const perDomain = new Map<string, number>();
  const perUnassigned = new Map<string, number>();
  for (const c of counted) {
    const home = homeOf.get(c.key)!;
    if (byKey.has(home)) for (const d of pathOf(home)) perDomain.set(d, (perDomain.get(d) ?? 0) + 1);
    else perUnassigned.set(home, (perUnassigned.get(home) ?? 0) + 1);
  }

  // Ligações entre blocos: cada par de componentes conta uma vez, com as vias de API e de evento.
  const links = new Map<string, Link>();
  const outside = new Map<string, boolean>();
  for (const p of pairRows) {
    if (ofTeam && !ofTeam.has(p.from) && !ofTeam.has(p.to)) continue;
    const a = blockOf(p.from);
    const b = blockOf(p.to);
    if (a.key === b.key || (a.outside && b.outside)) continue;
    outside.set(a.key, a.outside).set(b.key, b.outside);
    const id = JSON.stringify([a.key, b.key]);
    const link = links.get(id) ?? { from: a.key, to: b.key, dependencies: 0, api: 0, events: 0, pairs: [] };
    links.set(id, link);
    link.dependencies++;
    if (p.kinds.some((k) => k !== "SUBSCRIBES")) link.api++;
    if (p.kinds.includes("SUBSCRIBES")) link.events++;
    if (link.pairs.length < MAX_LINK_PAIRS) link.pairs.push({ from: p.from, to: p.to, via: p.kinds });
    else link.pairsTruncated = true;
  }

  // Os blocos: os de dentro sempre (no topo, os domínios raiz e os sem domínio que tiverem componentes); os de fora,
  // só os que têm ligação.
  const items = new Map<string, Item>();
  const domainItem = (key: string, outside: boolean): Item => ({
    key,
    type: "Domain",
    ...(byKey.get(key)?.name ? { name: byKey.get(key)!.name } : {}),
    ...(levelOf.get(key) ? { level: levelOf.get(key) } : {}),
    depth: pathOf(key).length,
    outside,
    components: perDomain.get(key) ?? 0,
  });
  const unassignedItem = (key: string, outside: boolean): Item => ({ key, type: "Unassigned", outside, components: perUnassigned.get(key) ?? 0 });
  const add = (key: string, outside: boolean) => {
    if (items.has(key)) return;
    if (byKey.has(key)) items.set(key, domainItem(key, outside));
    else if (key.startsWith("unassigned:")) items.set(key, unassignedItem(key, outside));
    else {
      const c = component.get(key);
      items.set(key, { key, type: "Component", ...(c?.name ? { name: c.name } : {}), ...(c?.kind ? { kind: c.kind } : {}), outside, components: 1 });
    }
  };
  if (!focus) {
    for (const d of domainRows) if (pathOf(d.key).length === 1 && (!ofTeam || perDomain.get(d.key))) add(d.key, false);
    for (const u of [UNASSIGNED.none, UNASSIGNED.many]) if (perUnassigned.get(u)) add(u, false);
  } else {
    for (const d of domainRows) if (parentOf.get(d.key) === focus && pathOf(d.key).length === focusPath.length + 1 && (!ofTeam || perDomain.get(d.key))) add(d.key, false);
    for (const c of counted) if (homeOf.get(c.key) === focus) add(c.key, false);
  }
  for (const l of links.values()) {
    add(l.from, outside.get(l.from)!);
    add(l.to, outside.get(l.to)!);
  }

  // Os níveis citados pelos domínios, de cima para baixo; na mesma posição, o que tem mais domínios.
  const levelCount = new Map<string, number>();
  for (const k of levelOf.values()) if (k) levelCount.set(k, (levelCount.get(k) ?? 0) + 1);
  const levels = [...new Map(domainRows.flatMap((d) => d.levels).map((l) => [l.key, l])).values()]
    .filter((l) => levelCount.has(l.key))
    .sort((a, b) => (a.order ?? Infinity) - (b.order ?? Infinity) || levelCount.get(b.key)! - levelCount.get(a.key)! || a.key.localeCompare(b.key));
  const typeRank: Record<ItemType, number> = { Domain: 0, Component: 1, Unassigned: 2 };
  return {
    levels,
    domains: domainRows.map((d) => ({
      key: d.key,
      ...(d.name ? { name: d.name } : {}),
      ...(parentOf.get(d.key) && pathOf(d.key).length > 1 ? { parent: parentOf.get(d.key) } : {}),
      ...(levelOf.get(d.key) ? { level: levelOf.get(d.key) } : {}),
      depth: pathOf(d.key).length,
      components: perDomain.get(d.key) ?? 0,
    })),
    ...(focus
      ? {
          focus: {
            key: focus,
            ...(byKey.get(focus)?.name ? { name: byKey.get(focus)!.name } : {}),
            ...(levelOf.get(focus) ? { level: levelOf.get(focus) } : {}),
            depth: focusPath.length,
            path: focusPath,
          },
        }
      : {}),
    ...(team ? { team } : {}),
    ...(s.environment ? { environment: s.environment } : {}),
    items: [...items.values()].sort(
      (a, b) => Number(a.outside) - Number(b.outside) || typeRank[a.type] - typeRank[b.type] || (a.name ?? a.key).localeCompare(b.name ?? b.key),
    ),
    links: [...links.values()].sort((a, b) => b.dependencies - a.dependencies || a.from.localeCompare(b.from) || a.to.localeCompare(b.to)),
  };
}
