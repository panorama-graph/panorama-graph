import { describe, expect, test } from "vitest";
import { GRAPH_NODE_SIZE, edgeLabel, fromDependencyEdges, fromOverview, layout, toGraphNode } from "../src/lib/graphLayout";
import type { DependencyEdge } from "../src/lib/types";

const facts = { dependent: [{ source: "pact", evidence: "e" }], provider: [{ source: "openapi", evidence: "e" }] };
const A = "component:a";
const B = "component:b";
const C = "component:c";

describe("grafo de dependências", () => {
  test("rótulo resume as vias e conta os endpoints", () => {
    expect(
      edgeLabel([
        { type: "CONSUMES", node: "api:b/http", facts },
        { type: "CALLS", node: "endpoint:b/GET /x", facts },
        { type: "CALLS", node: "endpoint:b/GET /y", facts },
      ]),
    ).toBe("API · 2 endpoints");
    expect(edgeLabel([{ type: "SUBSCRIBES", node: "topic:t", facts }])).toBe("evento");
  });

  test("arestas do component_dependencies viram uma por par, sem repetir a via", () => {
    const e = (from: string, to: string, type: string, node: string): DependencyEdge => ({ from, to, via: { type, node: { key: node, type: "Api" } }, facts });
    const edges = fromDependencyEdges([e(A, B, "CONSUMES", "api:b"), e(A, B, "CONSUMES", "api:b"), e(A, B, "CALLS", "endpoint:b/GET /x"), e(B, C, "SUBSCRIBES", "topic:t")]);
    expect(edges.map((x) => [x.id, x.via.length, x.label])).toEqual([
      [`${A}->${B}`, 2, "API · 1 endpoint"],
      [`${B}->${C}`, 1, "evento"],
    ]);
  });

  test("layout: quem depende fica à esquerda; arestas para fora da lista caem", () => {
    const nodes = [A, B, C].map((key) => toGraphNode({ key, type: "Component" }, A));
    const edges = fromOverview([
      { from: A, to: B, via: [{ type: "CONSUMES", node: "api:b", facts }] },
      { from: B, to: "component:fora", via: [{ type: "CONSUMES", node: "api:fora", facts }] },
    ]);
    const out = layout(nodes, edges);
    const x = Object.fromEntries(out.nodes.map((n) => [n.key, n.x]));
    expect(x[A]).toBeLessThan(x[B]);
    expect(out.edges.map((e) => e.id)).toEqual([`${A}->${B}`]);
    expect(out.nodes.find((n) => n.key === A)!.center).toBe(true);
    expect(out.nodes.find((n) => n.key === A)!.name).toBe("a");
  });
});

describe("layout com muitos componentes", () => {
  // Cada componente chama quatro outros, espalhados: ciclos, hubs e muitas ligações entre domínios.
  const big = (n: number, domains: number) => {
    const key = (i: number) => `component:c${i}`;
    const nodes = Array.from({ length: n }, (_, i) => ({ ...toGraphNode({ key: key(i), type: "Component" }), ...(domains && i % 10 ? { group: `domain:d${i % domains}` } : {}) }));
    const edges = fromOverview(
      nodes.flatMap((_, i) => [1, 7, 31, 97].map((d) => ({ from: key(i), to: key((i * 3 + d) % n), via: [{ type: "CONSUMES", node: `api:${i}/${d}`, facts }] }))),
    );
    const groups = Array.from({ length: domains }, (_, i) => ({ key: `domain:d${i}`, name: `d${i}`, systems: [] }));
    return { nodes, edges, groups };
  };
  type Rect = { key: string; x: number; y: number; width: number; height: number };
  const overlaps = (rects: Rect[]) =>
    rects.flatMap((a, i) => rects.slice(i + 1).filter((b) => a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height).map((b) => [a.key, b.key]));

  test.each([
    [100, 13],
    [250, 13],
    [500, 13],
    [500, 1],
    [500, 0],
  ])("%i componentes em %i domínios: todos posicionados, sem sobreposição, sem travar", (n, domains) => {
    const { nodes, edges, groups } = big(n, domains);
    const start = performance.now();
    const out = layout(nodes, edges, groups);
    // Folgado de propósito: antes, levava dezenas de segundos ou esgotava a memória.
    expect(performance.now() - start).toBeLessThan(5000);
    expect(out.nodes).toHaveLength(n);
    expect(out.nodes.every((x) => Number.isFinite(x.x) && Number.isFinite(x.y))).toBe(true);
    const cards = out.nodes.map((x) => ({ ...x, ...GRAPH_NODE_SIZE }));
    expect(overlaps(cards)).toEqual([]);
    expect(overlaps([...out.groups, ...cards.filter((x) => !x.group)])).toEqual([]);
    // Mesmo com ciclos, o desenho não vira uma faixa.
    const width = Math.max(...cards.map((x) => x.x + x.width));
    const height = Math.max(...cards.map((x) => x.y + x.height));
    expect(width / height).toBeLessThan(5);
  });

  test("em colunas, quem depende continua à esquerda", () => {
    const key = (layer: number, i: number) => `component:l${layer}-${i}`;
    const nodes = [0, 1, 2].flatMap((l) => Array.from({ length: 30 }, (_, i) => toGraphNode({ key: key(l, i), type: "Component" })));
    const edges = fromOverview(
      [0, 1].flatMap((l) => Array.from({ length: 300 }, (_, i) => ({ from: key(l, i % 30), to: key(l + 1, (i * 7 + Math.floor(i / 30)) % 30), via: [{ type: "CONSUMES", node: `api:${l}/${i}`, facts }] }))),
    );
    const x = new Map(layout(nodes, edges).nodes.map((n) => [n.key, n.x]));
    expect(edges.filter((e) => x.get(e.from)! >= x.get(e.to)!)).toEqual([]);
  });
});

describe("nome de exibição", () => {
  test("endpoint e API pela chave", async () => {
    const { displayName } = await import("../src/lib/nodes");
    expect(displayName({ key: "endpoint:product-catalog-api/GET /products/{}" })).toBe("GET /products/{}");
    expect(displayName({ key: "api:product-catalog-api/http" })).toBe("product-catalog-api/http");
    expect(displayName({ key: "component:x" })).toBe("x");
    expect(displayName({ key: "lib:maven/org.acme:service-platform", name: "service-platform" })).toBe("service-platform");
  });
});

describe("componente no recorte de um ambiente", () => {
  test("a versão implantada vem na legenda; sem ela, a legenda é o kind", () => {
    expect(toGraphNode({ key: A, type: "Component", kind: "service", version: "1.0.0" }).caption).toBe("service · 1.0.0");
    expect(toGraphNode({ key: A, type: "Component", kind: "service" })).not.toHaveProperty("caption");
  });
});

describe("caixas sem ligação", () => {
  test("vão numa grade abaixo das ligadas, e não numa coluna só", () => {
    const nodes = ["a", "b", ...Array.from({ length: 12 }, (_, i) => `s${i}`)].map((k) => toGraphNode({ key: `component:${k}` }));
    const edges = fromOverview([{ from: "component:a", to: "component:b", via: [{ type: "CONSUMES", node: "api:b", facts }] }]);
    const out = layout(nodes, edges);
    const loose = out.nodes.filter((n) => n.key.startsWith("component:s"));
    expect(new Set(loose.map((n) => n.x)).size).toBeGreaterThan(2);
    const tiedBottom = Math.max(...out.nodes.filter((n) => !n.key.startsWith("component:s")).map((n) => n.y));
    expect(Math.min(...loose.map((n) => n.y))).toBeGreaterThan(tiedBottom);
  });
});
