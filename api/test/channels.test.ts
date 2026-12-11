import { afterAll, beforeAll, beforeEach, describe, expect, test } from "vitest";
import type { FastifyInstance } from "fastify";
import { buildApp } from "../src/app";
import { createTestDb, resetDatabase, silentLogger } from "./setup";

/**
 * Tipos de componente da organização (árvore com o alcance herdado), canais (base e módulos) e o `bff` que deixou de
 * ser kind.
 *
 *   External Service (external) ─┬─ BFF ─── BFF de parceiro
 *                                └─ Proxy de fornecedor
 *   Domain Service (domain)
 *
 *   app (canal, tipo Aplicativo): app-shell (base), pix-module (módulo); pix-module → pix-bff → pix-api
 */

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
const keys = (xs: { key: string }[]) => xs.map((x) => x.key).sort();
const component = (name: string, props: Record<string, unknown> = {}): Node => ({
  key: `component:${name}`,
  type: "Component",
  props: { name, kind: "service", ...props },
});
const type = (id: string, name: string, props: Record<string, unknown> = {}): Node => ({
  key: `component-type:${id}`,
  type: "ComponentType",
  props: { name, ...props },
});
const T = {
  external: "component-type:external",
  bff: "component-type:bff",
  partner: "component-type:partner-bff",
  proxy: "component-type:vendor-proxy",
  domain: "component-type:domain",
};

const TYPES = [
  type("external", "External Service", { reach: "external" }),
  type("bff", "BFF"),
  type("partner-bff", "BFF de parceiro"),
  type("vendor-proxy", "Proxy de fornecedor"),
  type("domain", "Domain Service", { reach: "domain" }),
];
const TREE: Rel[] = [
  { type: "PART_OF", from: T.bff, to: T.external },
  { type: "PART_OF", from: T.partner, to: T.bff },
  { type: "PART_OF", from: T.proxy, to: T.external },
];

const loadAll = () =>
  ingest(
    [
      ...TYPES,
      component("app-shell", { kind: "mobile" }),
      component("pix-module", { kind: "library" }),
      component("pix-bff"),
      component("partner-bff"),
      component("serasa-proxy", { kind: "infra" }),
      component("pix-api"),
      { key: "api:pix-bff/http", type: "Api" },
      { key: "api:pix-api/http", type: "Api" },
      { key: "channel-type:mobile", type: "ChannelType", props: { name: "Aplicativo" } },
      { key: "channel:app", type: "Channel", props: { name: "App" } },
    ],
    [
      ...TREE,
      { type: "OF_TYPE", from: "component:pix-bff", to: T.bff },
      { type: "OF_TYPE", from: "component:partner-bff", to: T.partner },
      { type: "OF_TYPE", from: "component:serasa-proxy", to: T.proxy },
      { type: "OF_TYPE", from: "component:pix-api", to: T.domain },
      { type: "OF_TYPE", from: "channel:app", to: "channel-type:mobile" },
      { type: "OWNED_BY", from: "channel:app", to: "group:canais" },
      { type: "OWNED_BY", from: "component:pix-module", to: "group:pix" },
      { type: "OWNED_BY", from: "component:pix-bff", to: "group:pix" },
      { type: "COMPOSES", from: "component:app-shell", to: "channel:app", props: { role: "base" } },
      { type: "COMPOSES", from: "component:pix-module", to: "channel:app", props: { role: "module" } },
      { type: "PROVIDES", from: "component:pix-bff", to: "api:pix-bff/http" },
      { type: "PROVIDES", from: "component:pix-api", to: "api:pix-api/http" },
      { type: "CONSUMES", from: "component:pix-module", to: "api:pix-bff/http" },
      { type: "CONSUMES", from: "component:pix-bff", to: "api:pix-api/http" },
    ],
  );

describe("tipos de componente", () => {
  test("component_get traz o tipo com os tipos acima e o alcance herdado", async () => {
    expect((await loadAll()).statusCode).toBe(200);
    const { types } = await query("component_get", { component: "partner-bff" });
    expect(types).toHaveLength(1);
    expect(types[0].node.key).toBe(T.partner);
    expect(types[0].path.map((n: { key: string }) => n.key)).toEqual([T.bff, T.external]);
    expect(types[0].reach).toBe("external");
    const domain = await query("component_get", { component: "pix-api" });
    expect(domain.types[0]).toMatchObject({ path: [], reach: "domain" });
  });

  test("o filtro por tipo inclui os tipos abaixo dele, com o caminho", async () => {
    await loadAll();
    const external = await query("components_list", { type: "External Service" });
    expect(keys(external.components)).toEqual(["component:partner-bff", "component:pix-bff", "component:serasa-proxy"]);
    const partner = external.components.find((c: { key: string }) => c.key === "component:partner-bff");
    expect(partner.matchedBy[0].path.map((h: { type: string; node: { key: string } }) => [h.type, h.node.key])).toEqual([
      ["OF_TYPE", T.partner],
      ["PART_OF", T.bff],
      ["PART_OF", T.external],
    ]);
    expect(partner.types.map((e: { node: { key: string } }) => e.node.key)).toEqual([T.partner]);
    expect(keys((await query("components_list", { type: "BFF" })).components)).toEqual(["component:partner-bff", "component:pix-bff"]);
  });

  test("component_types devolve a árvore com o alcance declarado e o herdado", async () => {
    await loadAll();
    const { types } = await query("component_types");
    expect(types.map((t: { key: string; depth: number }) => [t.key, t.depth])).toEqual([
      [T.domain, 0],
      [T.external, 0],
      [T.bff, 1],
      [T.partner, 2],
      [T.proxy, 1],
    ]);
    const by = Object.fromEntries(types.map((t: { key: string }) => [t.key, t]));
    expect(by[T.external]).toMatchObject({ declaredReach: "external", reach: "external", components: 0 });
    expect(by[T.partner]).toMatchObject({ parent: T.bff, reach: "external", components: 1 });
    expect(by[T.partner]).not.toHaveProperty("declaredReach");
  });

  test("sem tipos carregados, component_types vem vazio com a cobertura", async () => {
    await ingest([component("api")]);
    const res = await query("component_types");
    expect(res.types).toEqual([]);
    expect(res.coverage.types.what).toContain("ComponentType");
  });

  test("a carga recusa dois tipos para o mesmo componente e alcance que contradiz o do tipo acima", async () => {
    const two = await ingest([...TYPES, component("x")], [
      ...TREE,
      { type: "OF_TYPE", from: "component:x", to: T.bff },
      { type: "OF_TYPE", from: "component:x", to: T.domain },
    ]);
    expect(two.statusCode).toBe(422);
    expect(two.body).toContain("mais de um tipo");

    const contradicts = await ingest([...TYPES.filter((t) => t.key !== T.bff), type("bff", "BFF", { reach: "internal" })], TREE);
    expect(contradicts.statusCode).toBe(422);
    expect(contradicts.body).toContain('reach \\"internal\\" contradiz');

    const repeats = await ingest([...TYPES.filter((t) => t.key !== T.bff), type("bff", "BFF", { reach: "external" })], TREE);
    expect(repeats.statusCode).toBe(200);
  });

  test("dois tipos afirmados por fontes diferentes são divergência", async () => {
    await loadAll();
    await ingest([], [{ type: "OF_TYPE", from: "component:pix-bff", to: T.domain }], { source: "wiki" });
    const { divergences } = await query("fact_divergences");
    expect(divergences).toEqual([
      expect.objectContaining({ kind: "targets", type: "OF_TYPE", from: expect.objectContaining({ key: "component:pix-bff" }) }),
    ]);
  });
});

describe("canais", () => {
  test("channel_get traz o tipo, o dono, a base e os módulos com os donos e o que está por trás", async () => {
    await loadAll();
    const res = await query("channel_get", { channel: "App" });
    expect(res.types.map((e: { node: { key: string } }) => e.node.key)).toEqual(["channel-type:mobile"]);
    expect(res.owners.map((e: { node: { key: string } }) => e.node.key)).toEqual(["group:canais"]);
    expect(res.components.map((c: { node: { key: string }; role: string }) => [c.node.key, c.role])).toEqual([
      ["component:app-shell", "base"],
      ["component:pix-module", "module"],
    ]);
    expect(res.components[1].owners.map((e: { node: { key: string } }) => e.node.key)).toEqual(["group:pix"]);
    // Só o que os componentes do canal usam direto: o pix-api fica atrás do BFF.
    expect(res.behind).toEqual([
      expect.objectContaining({ key: "component:pix-bff", usedBy: ["component:pix-module"], owners: [expect.objectContaining({ node: expect.objectContaining({ key: "group:pix" }) })] }),
    ]);
    expect(res.dependencies).toEqual([expect.objectContaining({ from: "component:pix-module", to: "component:pix-bff" })]);
  });

  test("component_get traz os canais com o papel, e o filtro por canal traz quem o compõe", async () => {
    await loadAll();
    const { channels } = await query("component_get", { component: "pix-module" });
    expect(channels).toEqual([expect.objectContaining({ node: expect.objectContaining({ key: "channel:app" }), role: "module" })]);
    expect(keys((await query("components_list", { channel: "channel:app" })).components)).toEqual([
      "component:app-shell",
      "component:pix-module",
    ]);
  });

  test("canal sem componentes vem com a cobertura", async () => {
    await ingest([{ key: "channel:ura", type: "Channel", props: { name: "URA" } }]);
    const res = await query("channel_get", { channel: "ura" });
    expect(res.components).toEqual([]);
    expect(res.coverage.components.what).toContain("COMPOSES");
  });
});

describe("bff deixou de ser kind", () => {
  test("a carga aceita bff e grava service; a consulta por bff responde como service", async () => {
    expect((await ingest([component("site-bff", { kind: "bff" }), component("job", { kind: "job" })])).statusCode).toBe(200);
    const { component: node } = await query("component_get", { component: "site-bff" });
    expect(node.props.kind).toBe("service");
    expect(await query("components_list", { kind: "bff" })).toEqual(await query("components_list", { kind: "service" }));
  });

  test("terminal é kind", async () => {
    expect((await ingest([component("atm", { kind: "terminal" })])).statusCode).toBe(200);
    expect(keys((await query("components_list", { kind: "terminal" })).components)).toEqual(["component:atm"]);
  });
});
