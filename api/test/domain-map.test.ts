import { afterAll, beforeAll, describe, expect, test } from "vitest";
import type { FastifyInstance } from "fastify";
import { buildApp } from "../src/app";
import { createTestDb, resetDatabase, silentLogger } from "./setup";

/**
 * O mapa de domínios: os blocos de cada recorte e as dependências contadas entre eles.
 *
 *   grupo ─┬─ pagamentos (sistema a: a1, a2)
 *          ├─ cartoes    (sistema b: b1)
 *          └─ (sistema d, direto no grupo: d1)
 *   outro ─── fiscal     (sistema c: c1)
 *   x: sem sistema; m: nos sistemas a e c (sem ancestral comum); k: nos sistemas a e b (ancestral comum: grupo)
 *
 *   a1 → b1 (API), c1 → a1 (evento), a2 → x (API), a1 → a2 (API, dentro de pagamentos)
 *
 * Níveis (AT_LEVEL): grupo e outro em "Grupo de domínio"; pagamentos e cartoes em "Domínio de negócio"; fiscal sem nível.
 */

const db = createTestDb();
let app: FastifyInstance;

const D = { grupo: "domain:grupo", pag: "domain:grupo/pagamentos", car: "domain:grupo/cartoes", outro: "domain:outro", fiscal: "domain:outro/fiscal" };
const c = (n: string) => `component:${n}`;
const L = { grupo: "domain-level:grupo", negocio: "domain-level:negocio", servico: "domain-level:servico" };

beforeAll(async () => {
  app = await buildApp({ db, logger: silentLogger });
  await resetDatabase(db);
  const nodes = [
    ...Object.values(D).map((key) => ({ key, type: "Domain", props: { name: key.split(/[:/]/).pop() } })),
    { key: L.grupo, type: "DomainLevel", props: { name: "Grupo de domínio", order: 1 } },
    { key: L.negocio, type: "DomainLevel", props: { name: "Domínio de negócio", order: 2 } },
    { key: L.servico, type: "DomainLevel", props: { name: "Domínio de serviço", order: 3 } }, // nenhum domínio nele
    ...["a1", "a2", "b1", "c1", "d1", "x", "m", "k"].map((n) => ({ key: c(n), type: "Component", props: { name: n, kind: "service" } })),
  ];
  const partOf = (from: string, to: string) => ({ type: "PART_OF", from, to });
  const atLevel = (from: string, to: string) => ({ type: "AT_LEVEL", from, to });
  const relations = [
    atLevel(D.grupo, L.grupo),
    atLevel(D.outro, L.grupo),
    atLevel(D.pag, L.negocio),
    atLevel(D.car, L.negocio),
    partOf(D.pag, D.grupo),
    partOf(D.car, D.grupo),
    partOf(D.fiscal, D.outro),
    partOf("system:a", D.pag),
    partOf("system:b", D.car),
    partOf("system:c", D.fiscal),
    partOf("system:d", D.grupo),
    ...[["a1", "a"], ["a2", "a"], ["b1", "b"], ["c1", "c"], ["d1", "d"], ["m", "a"], ["m", "c"], ["k", "a"], ["k", "b"]].map(([n, s]) => partOf(c(n), `system:${s}`)),
    { type: "PROVIDES", from: c("b1"), to: "api:b1/http" },
    { type: "CONSUMES", from: c("a1"), to: "api:b1/http" },
    { type: "PROVIDES", from: c("x"), to: "api:x/http" },
    { type: "CONSUMES", from: c("a2"), to: "api:x/http" },
    { type: "PROVIDES", from: c("a2"), to: "api:a2/http" },
    { type: "CONSUMES", from: c("a1"), to: "api:a2/http" },
    { type: "PUBLISHES", from: c("a1"), to: "topic:pagamento-feito" },
    { type: "SUBSCRIBES", from: c("c1"), to: "topic:pagamento-feito" },
    { type: "OWNED_BY", from: c("a1"), to: "group:time-a" },
  ];
  const payload = { source: "service-catalog", evidenceBase: "catalog#", observedAt: "2026-10-01T10:00:00.000Z", nodes, relations };
  const res = await app.inject({ method: "POST", url: "/v1/ingest", payload });
  expect(res.statusCode, res.body).toBe(200);
});
afterAll(async () => {
  await app.close();
  await db.close();
});

type Item = { key: string; outside: boolean; components: number };
type Link = { from: string; to: string; dependencies: number; api: number; events: number; pairs: { from: string; to: string }[] };
async function map(args: Record<string, unknown> = {}) {
  const res = await app.inject({ method: "POST", url: "/v1/queries/domain_map", payload: args });
  expect(res.statusCode, res.body).toBe(200);
  return res.json<{
    levels: { key: string; name?: string; order?: number }[];
    domains: { key: string; level?: string; depth: number; parent?: string; components: number }[];
    focus?: { path: string[]; level?: string; depth: number };
    items: (Item & { level?: string; depth?: number })[];
    links: Link[];
  }>();
}
const blocks = (items: Item[]) => Object.fromEntries(items.map((i) => [i.key, { outside: i.outside, components: i.components }]));
const links = (ls: Link[]) => ls.map((l) => `${l.from} -> ${l.to} (${l.api} api, ${l.events} eventos)`).sort();

describe("domain_map", () => {
  test("sem recorte: os domínios do topo, os blocos sem domínio e os níveis que os domínios citam", async () => {
    const m = await map();
    // O nível sem domínio não vem; o domínio sem nível não cita nenhum.
    expect(m.levels).toEqual([
      { key: L.grupo, name: "Grupo de domínio", order: 1 },
      { key: L.negocio, name: "Domínio de negócio", order: 2 },
    ]);
    expect(m.domains.find((d) => d.key === D.pag)).toEqual({ key: D.pag, name: "pagamentos", level: L.negocio, depth: 2, parent: D.grupo, components: 2 });
    expect(m.domains.find((d) => d.key === D.fiscal)).toEqual({ key: D.fiscal, name: "fiscal", depth: 2, parent: D.outro, components: 1 });
    expect(m.items.find((i) => i.key === D.grupo)).toMatchObject({ level: L.grupo, depth: 1 });
    expect(blocks(m.items)).toEqual({
      [D.grupo]: { outside: false, components: 5 }, // a1, a2, b1, d1 e k (no ancestral comum)
      [D.outro]: { outside: false, components: 1 },
      "unassigned:none": { outside: false, components: 1 },
      "unassigned:many": { outside: false, components: 1 },
    });
    // a1 → a2 e a1 → b1 ficam dentro do grupo.
    expect(links(m.links)).toEqual([`${D.grupo} -> unassigned:none (1 api, 0 eventos)`, `${D.outro} -> ${D.grupo} (0 api, 1 eventos)`]);
  });

  test("num domínio: os subdomínios e os componentes ligados direto a ele; de fora, só quem tem ligação", async () => {
    const m = await map({ domain: D.grupo });
    expect(m.focus?.path).toEqual([D.grupo]);
    expect(blocks(m.items)).toEqual({
      [D.pag]: { outside: false, components: 2 },
      [D.car]: { outside: false, components: 1 },
      [c("d1")]: { outside: false, components: 1 },
      [c("k")]: { outside: false, components: 1 },
      [D.outro]: { outside: true, components: 1 },
      "unassigned:none": { outside: true, components: 1 },
    });
    expect(links(m.links)).toEqual([
      `${D.pag} -> ${D.car} (1 api, 0 eventos)`,
      `${D.pag} -> unassigned:none (1 api, 0 eventos)`,
      `${D.outro} -> ${D.pag} (0 api, 1 eventos)`,
    ]);
  });

  test("no último nível, os componentes; o irmão aparece como domínio de fora, e o par vem na ligação", async () => {
    const m = await map({ domain: "pagamentos" });
    expect(m.focus).toMatchObject({ path: [D.grupo, D.pag], level: L.negocio, depth: 2 });
    expect(blocks(m.items)).toEqual({
      [c("a1")]: { outside: false, components: 1 },
      [c("a2")]: { outside: false, components: 1 },
      [D.car]: { outside: true, components: 1 },
      [D.outro]: { outside: true, components: 1 },
      "unassigned:none": { outside: true, components: 1 },
    });
    const a1 = m.links.find((l) => l.from === c("a1") && l.to === D.car)!;
    expect(a1.pairs).toEqual([{ from: c("a1"), to: c("b1"), via: ["CONSUMES"] }]);
    expect(links(m.links)).toContain(`${c("a1")} -> ${c("a2")} (1 api, 0 eventos)`);
  });

  test("com time: conta só os componentes do time e as ligações em que ele está", async () => {
    const m = await map({ team: "group:time-a" });
    expect(blocks(m.items)).toEqual({
      [D.grupo]: { outside: false, components: 1 },
      [D.outro]: { outside: false, components: 0 },
    });
    expect(links(m.links)).toEqual([`${D.outro} -> ${D.grupo} (0 api, 1 eventos)`]);
  });

  test("a visão geral de um domínio diz o domínio de quem está do outro lado", async () => {
    const res = await app.inject({ method: "POST", url: "/v1/queries/architecture_overview", payload: { domain: D.pag } });
    const { outside } = res.json<{ outside: { key: string; domains: { key: string }[] }[] }>();
    expect(outside.map((o) => [o.key, o.domains.map((d) => d.key)])).toEqual([
      [c("b1"), [D.car]],
      [c("c1"), [D.fiscal]],
      [c("x"), []],
    ]);
  });
});
