import { afterAll, beforeAll, beforeEach, describe, expect, test } from "vitest";
import type { FastifyInstance } from "fastify";
import { buildApp } from "../src/app";
import { createTestDb, resetDatabase, silentLogger } from "./setup";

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
const nextTime = () => new Date(Date.UTC(2026, 9, 2, 10, 0, clock++)).toISOString();

const post = (url: string, payload: unknown) => app.inject({ method: "POST", url: `/v1${url}`, payload: payload as Record<string, unknown> });

const COMP = "component:orders-api";
const TOPIC = "topic:order-created";
const OTHER = "topic:order-cancelled";

type Change = {
  change: string;
  node?: { key: string };
  relation?: { type: string; from: string; to: string };
  state: string;
  evidence: string;
  props?: Record<string, unknown>;
  before?: Record<string, unknown>;
  decision?: { kind: string; by: string };
};
type Ingested = { loadId: string; changes: Change[]; counts: { relations: { stale: number } } };
type LoadGet = {
  load: { id: string; source: string; state?: string };
  previous?: { id: string };
  recorded: boolean;
  total: number;
  nodes: { key: string; status: string }[];
  changes: Change[];
};

/** Um agente leu o código: o componente publica um ou dois tópicos. */
const agent = (topics: { key: string; evidence: string; name?: string }[], query = "") =>
  post(`/ingest${query}`, {
    source: "asyncapi",
    scope: { component: "orders-api" },
    observedAt: nextTime(),
    state: "inferred",
    evidenceBase: "shop/orders-api@abc:",
    nodes: topics.map((t) => ({ key: t.key, type: "Topic", props: { name: t.name ?? t.key.slice(6) }, evidence: "asyncapi.yaml" })),
    relations: topics.map((t) => ({ type: "PUBLISHES", from: COMP, to: t.key, evidence: t.evidence })),
  });

const loadGet = async (load: string) => {
  const res = await post("/queries/load_get", { load });
  expect(res.statusCode).toBe(200);
  return res.json<LoadGet>();
};

const summary = (changes: Change[]) =>
  changes.map((c) => `${c.change} ${c.node ? c.node.key : `${c.relation!.from} -${c.relation!.type}-> ${c.relation!.to}`}`).sort();

describe("o que cada carga mudou", () => {
  test("a primeira carga só cria; a seguinte lista o que mudou, com o valor de antes, e o que virou stale", async () => {
    const first = (await agent([{ key: TOPIC, evidence: "Publisher.java#L10" }, { key: OTHER, evidence: "Publisher.java#L30" }])).json<Ingested>();
    expect(summary(first.changes)).toEqual([
      `created ${COMP} -PUBLISHES-> ${OTHER}`,
      `created ${COMP} -PUBLISHES-> ${TOPIC}`,
      `created ${OTHER}`,
      `created ${TOPIC}`,
    ]);
    expect(first.changes.every((c) => c.state === "inferred")).toBe(true);

    // Igual: nada a listar.
    const same = (await agent([{ key: TOPIC, evidence: "Publisher.java#L10" }, { key: OTHER, evidence: "Publisher.java#L30" }])).json<Ingested>();
    expect(same.changes).toEqual([]);

    const second = (await agent([{ key: TOPIC, evidence: "Publisher.java#L12", name: "pedido-criado" }])).json<Ingested>();
    expect(summary(second.changes)).toEqual([
      `stale ${COMP} -PUBLISHES-> ${OTHER}`,
      `stale ${OTHER}`,
      `updated ${COMP} -PUBLISHES-> ${TOPIC}`,
      `updated ${TOPIC}`,
    ]);
    const rel = second.changes.find((c) => c.relation && c.change === "updated")!;
    expect(rel).toMatchObject({ evidence: "shop/orders-api@abc:Publisher.java#L12", before: { evidence: "shop/orders-api@abc:Publisher.java#L10" } });
    const node = second.changes.find((c) => c.node && c.change === "updated")!;
    expect(node).toMatchObject({ props: { name: "pedido-criado" }, before: { props: { name: "order-created" } } });
    expect(node.before).not.toHaveProperty("evidence");

    const got = await loadGet(second.loadId);
    expect(got).toMatchObject({ load: { id: second.loadId, source: "asyncapi", state: "inferred" }, previous: { id: same.loadId }, recorded: true, total: 4 });
    expect(summary(got.changes)).toEqual(summary(second.changes));
    expect(got.nodes.find((n) => n.key === OTHER)?.status).toBe("stale");
    expect(got.nodes.find((n) => n.key === COMP)).toBeDefined();
    expect((await loadGet(first.loadId)).previous).toBeUndefined();
  });

  test("a mudança traz a decisão vigente da curadoria sobre o fato", async () => {
    const first = (await agent([{ key: TOPIC, evidence: "Publisher.java#L10" }])).json<Ingested>();
    await post("/curation/reject", { relation: { type: "PUBLISHES", from: COMP, to: TOPIC }, reason: "código morto" });
    await post("/curation/confirm", { node: TOPIC, reason: "existe no broker" });
    const got = await loadGet(first.loadId);
    const decisions = Object.fromEntries(got.changes.map((c) => [c.node ? "node" : "relation", c.decision?.kind]));
    expect(decisions).toEqual({ node: "confirm", relation: "reject" });
  });

  test("o dryRun lista o que entraria e o que viraria stale, sem gravar", async () => {
    await agent([{ key: TOPIC, evidence: "Publisher.java#L10" }]);
    const dry = (await agent([{ key: OTHER, evidence: "Publisher.java#L30" }], "?dryRun=true")).json<Ingested & { dryRun: true }>();
    expect(dry.dryRun).toBe(true);
    expect(summary(dry.changes)).toEqual([
      `created ${COMP} -PUBLISHES-> ${OTHER}`,
      `created ${OTHER}`,
      `stale ${COMP} -PUBLISHES-> ${TOPIC}`,
      `stale ${TOPIC}`,
    ]);
    expect((await post("/queries/load_get", { load: dry.loadId })).statusCode).toBe(404);
  });

  test("a aposentadoria registra o que virou stale", async () => {
    await agent([{ key: TOPIC, evidence: "Publisher.java#L10" }]);
    const res = await post("/scopes/retire", {
      scope: { component: "orders-api" },
      observedAt: nextTime(),
      retiredBy: "portal",
      reason: "removido",
      evidence: "ticket 42",
    });
    const { sources } = res.json<{ sources: { loadId: string; changes: Change[] }[] }>();
    expect(summary(sources[0].changes)).toEqual([`stale ${COMP} -PUBLISHES-> ${TOPIC}`, `stale ${TOPIC}`]);
    const got = await loadGet(sources[0].loadId);
    expect(got.load).toMatchObject({ retired: { by: "portal" } });
    expect(got.load.state).toBeUndefined();
    expect(got.changes.every((c) => c.change === "stale" && c.state === "inferred")).toBe(true);
  });

  test("sources_status com changedOnly deixa de fora as cargas que não mudaram nada", async () => {
    const first = (await agent([{ key: TOPIC, evidence: "Publisher.java#L10" }])).json<Ingested>();
    const same = (await agent([{ key: TOPIC, evidence: "Publisher.java#L10" }])).json<Ingested>();
    const ids = async (args: Record<string, unknown>) =>
      (await post("/queries/sources_status", args)).json<{ loads: { id: string }[] }>().loads.map((l) => l.id);
    expect(await ids({ source: "asyncapi" })).toEqual([same.loadId, first.loadId]);
    expect(await ids({ source: "asyncapi", changedOnly: true })).toEqual([first.loadId]);
  });

  test("carga anterior ao registro vem com recorded false", async () => {
    const { loadId } = (await agent([{ key: TOPIC, evidence: "Publisher.java#L10" }])).json<Ingested>();
    await db.write(`MATCH (l:Load {id: $loadId}) REMOVE l.changes`, { loadId });
    const got = await loadGet(loadId);
    expect(got).toMatchObject({ recorded: false, total: 0, changes: [] });
  });
});
