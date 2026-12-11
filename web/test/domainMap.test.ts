import { describe, expect, test } from "vitest";
import { BLOCK, curvedPath, filterMap, domainFilters, filterOptions, itemCaption, levelLabel, linkHint, linkLabel, mapLayout, mapSelection, parseDirection, pathOf } from "../src/lib/domainMap";
import { overviewGraph } from "../src/lib/graphLayout";
import type { DomainMap, Overview, OverviewComponent } from "../src/lib/types";

const G = "domain:grupo";
const P = "domain:grupo/pagamentos";
const C = "domain:grupo/cartoes";
const O = "domain:outro";
const F = "domain:outro/fiscal";

const LG = "domain-level:grupo";
const LN = "domain-level:negocio";

const link = (from: string, to: string, api: number, events: number) => ({ from, to, dependencies: api + events, api, events, pairs: [] });

/** O recorte em pagamentos: a1 e a2 dentro; cartões e outro fora. Fiscal não tem nível afirmado. */
const map: DomainMap = {
  levels: [
    { key: LG, name: "Grupo de domínio", order: 1 },
    { key: LN, name: "Domínio de negócio", order: 2 },
  ],
  domains: [
    { key: G, name: "Grupo", level: LG, depth: 1, components: 4 },
    { key: P, name: "Pagamentos", parent: G, level: LN, depth: 2, components: 2 },
    { key: C, name: "Cartões", parent: G, level: LN, depth: 2, components: 1 },
    { key: O, name: "Outro", level: LG, depth: 1, components: 1 },
    { key: F, name: "Fiscal", parent: O, depth: 2, components: 1 },
  ],
  focus: { key: P, name: "Pagamentos", level: LN, depth: 2, path: [G, P] },
  items: [
    { key: "component:a1", type: "Component", name: "a1", kind: "service", outside: false, components: 1 },
    { key: "component:a2", type: "Component", name: "a2", kind: "job", outside: false, components: 1 },
    { key: C, type: "Domain", name: "Cartões", level: LN, depth: 2, outside: true, components: 1 },
    { key: O, type: "Domain", name: "Outro", level: LG, depth: 1, outside: true, components: 1 },
  ],
  links: [link("component:a1", "component:a2", 1, 0), link("component:a1", C, 1, 0), link(O, "component:a1", 0, 1)],
};

describe("mapa de domínios", () => {
  test("direção: entrada, saída e interno; os de fora ficam só com ligação", () => {
    const keys = (d: Parameters<typeof filterMap>[1]) => {
      const m = filterMap(map, d);
      return [m.items.map((i) => i.key), m.links.map((l) => `${l.from}->${l.to}`)];
    };
    expect(keys("entrada")).toEqual([["component:a1", "component:a2", O], [`${O}->component:a1`]]);
    expect(keys("saida")).toEqual([["component:a1", "component:a2", C], [`component:a1->${C}`]]);
    expect(keys("interno")).toEqual([["component:a1", "component:a2"], ["component:a1->component:a2"]]);
    expect(keys("")[1]).toHaveLength(3);
    expect(parseDirection("saida")).toBe("saida");
    expect(parseDirection("qualquer")).toBe("");
  });

  test("filtros por nível: os níveis do grafo, em ordem, e o domínio sem nível pela posição", () => {
    const filters = domainFilters(map);
    expect(filters.map((f) => f.label)).toEqual(["Grupo de domínio", "Domínio de negócio", "Subdomínio"]);
    const [grupo, negocio, sub] = filters;
    expect(pathOf(map.domains, P)).toEqual([G, P]);
    const keys = (f: typeof grupo, path: string[]) => filterOptions(map.domains, f, path, filters).map((d) => d.key);
    expect(keys(grupo, [])).toEqual([G, O]);
    expect(keys(negocio, [])).toEqual([C, P]);
    expect(keys(negocio, [G])).toEqual([C, P]);
    expect(keys(negocio, [O])).toEqual([]);
    expect(keys(sub, [O])).toEqual([F]);
    expect(levelLabel(map.levels, map.domains[4])).toBe("Subdomínio");
  });

  test("sem nível nenhum no grafo: Domínio no topo e Subdomínio abaixo", () => {
    const domains = map.domains.map(({ level: _, ...d }) => d);
    const filters = domainFilters({ levels: [], domains });
    expect(filters.map((f) => f.label)).toEqual(["Domínio", "Subdomínio"]);
    expect(filterOptions(domains, filters[1], [G], filters).map((d) => d.key)).toEqual([C, P]);
  });

  test("níveis na mesma posição: o que tem mais domínios primeiro; a hierarquia não depende do order", () => {
    // Um domínio de negócio direto no topo, sem grupo acima.
    const domains = [...map.domains, { key: "domain:solto", name: "Solto", level: LN, depth: 1, components: 0 }];
    const filters = domainFilters({ levels: map.levels, domains });
    expect(filterOptions(domains, filters[1], [], filters).map((d) => d.key)).toEqual([C, P, "domain:solto"]);
  });

  test("legendas: o nome do nível e a contagem; a seta com API e evento", () => {
    expect(itemCaption(map.items[2], map.levels)).toBe("fora · domínio de negócio");
    expect(itemCaption({ ...map.items[2], outside: false, components: 3 }, map.levels)).toBe("3 componentes");
    expect(itemCaption(map.items[0], map.levels)).toBe("service");
    expect(linkLabel(link(G, O, 3, 2))).toBe("5");
    expect(linkHint(link(G, O, 3, 2))).toBe("5 dependências: 3 por API, 2 por evento. Clique para ver os pares.");
  });

  test("no desenho, os de dentro no contorno; à esquerda quem só depende do recorte, à direita os demais", () => {
    const { blocks, links } = mapSelection(map, "");
    const { positions, contour } = mapLayout(blocks.map((b) => b.item), [...links.values()], true);
    const x = (k: string) => positions.get(k)!.x;
    expect(contour).toBeDefined();
    for (const k of ["component:a1", "component:a2"]) {
      expect(x(k)).toBeGreaterThan(contour!.x);
      expect(x(k) + BLOCK.width).toBeLessThan(contour!.x + contour!.width);
    }
    expect(x(O) + BLOCK.width).toBeLessThan(contour!.x); // outro → a1: entrada
    expect(x(C)).toBeGreaterThan(contour!.x + contour!.width); // a1 → cartões: saída
    expect(blocks.find((b) => b.key === C)?.caption).toBe("fora · domínio de negócio");
  });

  test("a seta de ida e a de volta saem por lados diferentes e param na borda do bloco", () => {
    const a = { x: 0, y: 0 };
    const b = { x: 600, y: 0 };
    const ida = curvedPath(a, b);
    const volta = curvedPath(b, a);
    expect(Math.sign(ida.mid.y)).toBe(-Math.sign(volta.mid.y));
    expect(ida.path.startsWith(`M${BLOCK.width / 2 + 4},`)).toBe(true);
  });
});

describe("componentes por direção", () => {
  const component = (key: string, domain: string): OverviewComponent => ({
    key,
    kind: "service",
    owners: [],
    systems: [{ key: "system:s", domains: [{ key: domain, facts: [] }], facts: [] }],
    stack: [],
    provides: [],
    resources: [],
    data: [],
    libraries: 0,
  });
  const facts = { dependent: [], provider: [] };
  const via = [{ type: "CONSUMES" as const, node: "api:x", facts }];
  const data: Overview = {
    filters: { domain: P },
    components: [component("component:a1", P), component("component:a2", P)],
    outside: [
      { key: "component:b1", name: "b1", kind: "terminal", domains: [{ key: C, name: "Cartões" }] },
      { key: "component:c1", name: "c1", domains: [{ key: F, name: "Fiscal" }] },
    ],
    dependencies: [
      { from: "component:a1", to: "component:a2", via },
      { from: "component:a1", to: "component:b1", via },
      { from: "component:c1", to: "component:a1", via },
    ],
    libraryLinks: [],
    topics: [],
    nodes: { current: {} },
    sources: [],
  };
  const layers = new Set(["service", "terminal", "api", "dominios"]);

  test("os de fora com nome e tipo, no contorno do domínio deles", () => {
    const g = overviewGraph(data, layers);
    expect(g.nodes.find((n) => n.key === "component:b1")).toMatchObject({ name: "b1", kind: "terminal", group: C });
    expect(g.groups?.map((x) => [x.key, x.outside ?? false])).toEqual([
      [C, true],
      [F, true],
      [P, false],
    ]);
  });

  test("entrada deixa só quem está fora e depende do recorte; os de dentro ficam", () => {
    const g = overviewGraph(data, layers, "entrada");
    expect(g.edges.map((e) => e.id)).toEqual(["component:c1->component:a1"]);
    expect(g.nodes.map((n) => n.key).sort()).toEqual(["component:a1", "component:a2", "component:c1"]);
    expect(overviewGraph(data, layers, "interno").edges.map((e) => e.id)).toEqual(["component:a1->component:a2"]);
  });
});
