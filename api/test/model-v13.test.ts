import { afterAll, beforeAll, beforeEach, describe, expect, test } from "vitest";
import type { FastifyInstance } from "fastify";
import { buildApp } from "../src/app";
import { ensureConstraints } from "../src/db/constraints";
import { createTestDb, resetDatabase, silentLogger } from "./setup";

/** O que a versão 13 do modelo trouxe: `web` e `mobile`, o nome obsoleto `frontend`, a criticidade e os subdomínios. */

const db = createTestDb();
let app: FastifyInstance;

beforeAll(async () => {
  app = await buildApp({ db, logger: silentLogger });
});
beforeEach(() => resetDatabase(db));
afterAll(async () => {
  await app.close();
  await db.close();
});

let clock = 0;
type Node = { key: string; type: string; props?: Record<string, unknown> };
type Rel = { type: string; from: string; to: string; props?: Record<string, unknown> };
async function ingest(nodes: Node[], relations: Rel[] = [], extra: Record<string, unknown> = {}) {
  const observedAt = new Date(Date.UTC(2026, 9, 1, 10, 0, clock++)).toISOString();
  const payload = { source: "service-catalog", evidenceBase: "catalog#", observedAt, nodes, relations, ...extra };
  return app.inject({ method: "POST", url: "/v1/ingest", payload });
}
async function query(name: string, args: Record<string, unknown> = {}) {
  const res = await app.inject({ method: "POST", url: `/v1/queries/${name}`, payload: args });
  expect(res.statusCode, res.body).toBe(200);
  return res.json();
}
const component = (name: string, props: Record<string, unknown> = {}): Node => ({ key: `component:${name}`, type: "Component", props: { name, ...props } });
const keys = (xs: { key: string }[]) => xs.map((x) => x.key).sort();

describe("kind obsoleto", () => {
  test("a carga aceita frontend e grava web; recarregar com web não muda nada", async () => {
    expect((await ingest([component("site", { kind: "frontend" }), component("app", { kind: "mobile" })])).statusCode).toBe(200);
    const { components } = await query("components_list", { kind: "web" });
    expect(components).toEqual([expect.objectContaining({ key: "component:site", props: expect.objectContaining({ kind: "web" }) })]);
    expect(keys((await query("components_list", { kind: "mobile" })).components)).toEqual(["component:app"]);

    const again = await ingest([component("site", { kind: "web" }), component("app", { kind: "mobile" })]);
    expect(again.json().counts.nodes).toMatchObject({ unchanged: 2, updated: 0 });
  });

  test("as consultas aceitam frontend e respondem como web", async () => {
    await ingest(
      [component("site", { kind: "web" }), component("api", { kind: "service" }), { key: "api:api/http", type: "Api" }],
      [
        { type: "PROVIDES", from: "component:api", to: "api:api/http" },
        { type: "CONSUMES", from: "component:site", to: "api:api/http" },
      ],
    );
    expect(await query("components_list", { kind: "frontend" })).toEqual(await query("components_list", { kind: "web" }));
    const deps = { component: "component:api", direction: "in" };
    const old = await query("component_dependencies", { ...deps, kind: "frontend" });
    expect(old).toEqual(await query("component_dependencies", { ...deps, kind: "web" }));
    expect(old.kind).toBe("web");
    expect(keys(old.components)).toEqual(["component:site"]);
  });

  test("a subida converte o que já estava gravado, inclusive nos retratos congelados", async () => {
    await ingest([component("site", { kind: "web" }), component("api", { kind: "service" })]);
    await ingest([component("site", { kind: "web", description: 'cita "kind":"frontend" no texto' })], [], {
      source: "build",
      scope: { component: "site", commit: "abc" },
      revision: { component: "component:site", commit: "abc" },
    });
    // Como um banco da v12 guardava.
    await db.write(`MATCH (c:Component {kind: 'web'}) SET c.kind = 'frontend'`);
    await db.write(`MATCH (cl:Claim) WHERE cl.props IS NOT NULL SET cl.props = replace(cl.props, '"kind":"web"', '"kind":"frontend"')`);

    const fresh = createTestDb(); // as restrições rodam uma vez por conexão
    await ensureConstraints(fresh);
    await fresh.close();

    const nodes = await db.read("MATCH (c:Component) RETURN c.key AS key, c.kind AS kind ORDER BY key");
    expect(nodes.records.map((r) => [r.get("key"), r.get("kind")])).toEqual([["component:api", "service"], ["component:site", "web"]]);
    const claims = await db.read("MATCH (cl:Claim) WHERE cl.props IS NOT NULL RETURN cl.props AS props");
    expect(claims.records.map((r) => JSON.parse(r.get("props")))).toEqual([
      { name: "site", kind: "web", description: 'cita "kind":"frontend" no texto' },
    ]);
  });
});

describe("criticidade", () => {
  test("vem na ponta das dependências, no nó e na visão geral; valor fora da lista é recusado", async () => {
    await ingest(
      [component("site", { kind: "web", criticality: "critical" }), component("api", { kind: "service" }), { key: "api:api/http", type: "Api" }],
      [
        { type: "PROVIDES", from: "component:api", to: "api:api/http" },
        { type: "CONSUMES", from: "component:site", to: "api:api/http" },
      ],
    );
    const deps = await query("component_dependencies", { component: "component:api", direction: "in" });
    const by = Object.fromEntries(deps.components.map((c: { key: string }) => [c.key, c]));
    expect(by["component:site"].criticality).toBe("critical");
    expect(by["component:api"]).not.toHaveProperty("criticality");
    const consumers = await query("api_consumers", { target: "component:api" });
    expect(consumers.consumers[0].component.criticality).toBe("critical");
    const overview = await query("architecture_overview");
    expect(overview.components.find((c: { key: string }) => c.key === "component:site").criticality).toBe("critical");

    const bad = await ingest([component("site", { criticality: "urgente" })]);
    expect(bad.statusCode).toBe(422);
    expect(bad.body).toContain("critical, high, medium, low");
  });
});

describe("subdomínios", () => {
  const domain = (id: string): Node => ({ key: `domain:${id}`, type: "Domain" });
  const system = (id: string): Node => ({ key: `system:${id}`, type: "System" });
  const partOf = (from: string, to: string): Rel => ({ type: "PART_OF", from, to });
  const nodes = [
    domain("grupo"), domain("negocio"), domain("servico"), domain("outro"),
    system("raso"), system("fundo"), system("fora"),
    component("raso"), component("fundo"), component("fora"),
  ];
  const tree = [
    partOf("domain:negocio", "domain:grupo"),
    partOf("domain:servico", "domain:negocio"),
    partOf("system:raso", "domain:grupo"),
    partOf("system:fundo", "domain:servico"),
    partOf("system:fora", "domain:outro"),
    partOf("component:raso", "system:raso"),
    partOf("component:fundo", "system:fundo"),
    partOf("component:fora", "system:fora"),
  ];

  test("o filtro por domínio inclui os subdomínios, com o caminho, na lista e na visão geral", async () => {
    expect((await ingest(nodes, tree)).statusCode).toBe(200);
    const all = await query("components_list", { domain: "domain:grupo" });
    expect(keys(all.components)).toEqual(["component:fundo", "component:raso"]);
    const deep = all.components.find((c: { key: string }) => c.key === "component:fundo");
    expect(deep.matchedBy[0].path.map((h: { node: { key: string } }) => h.node.key)).toEqual([
      "system:fundo", "domain:servico", "domain:negocio", "domain:grupo",
    ]);
    expect(deep.matchedBy[0].path.every((h: { facts: unknown[] }) => h.facts.length === 1)).toBe(true);
    // De cima não se desce para o irmão nem se sobe: o subdomínio traz só o que é dele.
    expect(keys((await query("components_list", { domain: "domain:servico" })).components)).toEqual(["component:fundo"]);
    expect(keys((await query("architecture_overview", { domain: "domain:grupo" })).components)).toEqual(["component:fundo", "component:raso"]);
  });

  test("domínios que se apontam em círculo não geram caminhos repetidos", async () => {
    await ingest(nodes, [...tree, partOf("domain:grupo", "domain:servico")]);
    const res = await query("components_list", { domain: "domain:grupo" });
    expect(keys(res.components)).toEqual(["component:fundo", "component:raso"]);
    for (const c of res.components) expect(c.matchedBy).toHaveLength(1);
  });

  test("a ligação que a fonte deixou de afirmar sai do filtro", async () => {
    await ingest(nodes, tree);
    await ingest(nodes, tree.filter((r) => r.from !== "domain:negocio"));
    expect(keys((await query("components_list", { domain: "domain:grupo" })).components)).toEqual(["component:raso"]);
  });

  test("subdomínio em dois domínios é divergência", async () => {
    await ingest(nodes, tree);
    await ingest([], [partOf("domain:negocio", "domain:outro")], { source: "wiki" });
    const { divergences } = await query("fact_divergences");
    expect(divergences).toEqual([expect.objectContaining({ kind: "targets", type: "PART_OF", from: expect.objectContaining({ key: "domain:negocio" }) })]);
  });
});
