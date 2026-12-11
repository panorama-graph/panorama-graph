import { describe, expect, test } from "vitest";
import { BLOCK, curvedPath, filterMap, itemCaption, levelOptions, linkHint, linkLabel, mapLayout, mapSelection, parseDirection, pathOf } from "../src/lib/domainMap";
import { overviewGraph } from "../src/lib/graphLayout";
import type { DomainMap, Overview, OverviewComponent } from "../src/lib/types";

const G = "domain:grupo";
const P = "domain:grupo/pagamentos";
const C = "domain:grupo/cartoes";
const O = "domain:outro";
const F = "domain:outro/fiscal";

const link = (from: string, to: string, api: number, events: number) => ({ from, to, dependencies: api + events, api, events, pairs: [] });

/** O recorte em pagamentos: a1 e a2 dentro; cartões e outro fora. */
const map: DomainMap = {
  levels: [
    { level: 1, name: "Grupo de domínio" },
    { level: 2, name: "Domínio de negócio" },
  ],
  domains: [
    { key: G, name: "Grupo", level: 1, components: 4 },
    { key: P, name: "Pagamentos", parent: G, level: 2, components: 2 },
    { key: C, name: "Cartões", parent: G, level: 2, components: 1 },
    { key: O, name: "Outro", level: 1, components: 1 },
    { key: F, name: "Fiscal", parent: O, level: 2, components: 1 },
  ],
  focus: { key: P, name: "Pagamentos", level: 2, path: [G, P] },
  items: [
    { key: "component:a1", type: "Component", name: "a1", kind: "service", outside: false, components: 1 },
    { key: "component:a2", type: "Component", name: "a2", kind: "job", outside: false, components: 1 },
    { key: C, type: "Domain", name: "Cartões", level: 2, outside: true, components: 1 },
    { key: O, type: "Domain", name: "Outro", level: 1, outside: true, components: 1 },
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

  test("filtros por nível: o caminho até o domínio e as opções de baixo restritas ao de cima", () => {
    expect(pathOf(map.domains, P)).toEqual([G, P]);
    expect(levelOptions(map.domains, 1, []).map((d) => d.key)).toEqual([G, O]);
    expect(levelOptions(map.domains, 2, []).map((d) => d.key)).toEqual([C, F, P]);
    expect(levelOptions(map.domains, 2, [O]).map((d) => d.key)).toEqual([F]);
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
      { key: "component:b1", name: "b1", kind: "bff", domains: [{ key: C, name: "Cartões" }] },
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
  const layers = new Set(["service", "bff", "api", "dominios"]);

  test("os de fora com nome e tipo, no contorno do domínio deles", () => {
    const g = overviewGraph(data, layers);
    expect(g.nodes.find((n) => n.key === "component:b1")).toMatchObject({ name: "b1", kind: "bff", group: C });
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
