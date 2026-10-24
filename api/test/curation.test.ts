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
const nextTime = () => new Date(Date.UTC(2026, 9, 1, 10, 0, clock++)).toISOString();

const post = (url: string, payload: unknown, headers?: Record<string, string>) =>
  app.inject({ method: "POST", url: `/v1${url}`, payload: payload as Record<string, unknown>, headers });

const COMP = "component:orders-api";
const REPO = "repo:gitlab/shop/orders-api";
const TOPIC = "topic:order-created";

/** O build afirma o componente e o repositório (observed). */
const build = () =>
  post("/ingest", {
    source: "build-manifest",
    scope: { component: "orders-api" },
    observedAt: nextTime(),
    evidenceBase: "shop/orders-api@abc:",
    nodes: [{ key: COMP, type: "Component", props: { kind: "service" }, evidence: "pom.xml" }],
    relations: [{ type: "HOSTED_IN", from: COMP, to: REPO, evidence: "pom.xml" }],
  });

/** Um agente leu o código e decidiu que o componente publica o tópico e que o tópico existe (inferred). */
const agent = (relations = true) =>
  post("/ingest", {
    source: "asyncapi",
    scope: { component: "orders-api" },
    observedAt: nextTime(),
    state: "inferred",
    evidenceBase: "shop/orders-api@abc:",
    nodes: [{ key: TOPIC, type: "Topic", props: { name: "order-created" }, evidence: "OrderPublisher.java#L12" }],
    relations: relations ? [{ type: "PUBLISHES", from: COMP, to: TOPIC, evidence: "OrderPublisher.java#L20" }] : [],
  });

const publishes = { relation: { type: "PUBLISHES", from: COMP, to: TOPIC } };

type Fact = { source: string; state: string; status: string; curation?: { by: string; reason: string }; rejected?: { id: string } };
type Rel = { type: string; direction: string; edges: { node: { key: string }; facts: Fact[] }[] };

async function publishFacts(includeStale = false): Promise<Fact[]> {
  const res = await post("/queries/node_get", { node: COMP, includeStale });
  const rel = res.json<{ relations: Rel[] }>().relations.find((r) => r.type === "PUBLISHES" && r.direction === "out");
  return rel?.edges[0]?.facts ?? [];
}

async function nodeStatus(key: string): Promise<string> {
  const { records } = await db.read(`MATCH (n:Node {key: $key}) RETURN n.status AS s`, { key });
  return records[0].get("s");
}

describe("curadoria", () => {
  test("confirmar cria a afirmação da curadoria, que fica quando o agente deixa de afirmar", async () => {
    await build();
    await agent();
    const res = await post("/curation/confirm", { ...publishes, reason: "conferi no código" });
    expect(res.statusCode).toBe(201);
    const curation = res.json<{ id: string; kind: string; by: string; facts: number }>();
    expect(curation).toMatchObject({ kind: "confirm", by: "Anônimo", facts: 1 });

    const facts = await publishFacts();
    expect(facts.map((f) => [f.source, f.state])).toEqual(
      expect.arrayContaining([
        ["asyncapi", "inferred"],
        ["curadoria", "confirmed"],
      ]),
    );
    expect(facts.find((f) => f.source === "curadoria")?.curation).toMatchObject({ by: "Anônimo", reason: "conferi no código" });

    await agent(false);
    expect((await publishFacts()).map((f) => f.source)).toEqual(["curadoria"]);

    expect((await post("/curation/confirm", { ...publishes, reason: "de novo" })).statusCode).toBe(409);

    const revoked = await post(`/curation/${curation.id}/revoke`, { reason: "o tópico mudou" });
    expect(revoked.statusCode).toBe(200);
    expect(revoked.json()).toMatchObject({ revoked: { by: "Anônimo", reason: "o tópico mudou" } });
    expect(await publishFacts()).toEqual([]);
    expect((await post(`/curation/${curation.id}/revoke`, { reason: "outra vez" })).statusCode).toBe(409);
  });

  test("rejeitar tira as inferidas do retrato, inclusive as de cargas futuras, até revogar", async () => {
    await build();
    await agent();
    const res = await post("/curation/reject", { ...publishes, reason: "o publisher é código morto" });
    expect(res.statusCode).toBe(201);
    const { id } = res.json<{ id: string }>();

    expect(await publishFacts()).toEqual([]);
    const shown = await publishFacts(true);
    expect(shown).toHaveLength(1);
    expect(shown[0].rejected).toMatchObject({ id });

    // A recarga do agente afirma de novo, e a rejeição continua valendo.
    await agent();
    expect(await publishFacts()).toEqual([]);

    expect((await post("/curation/confirm", { ...publishes, reason: "mudei de ideia" })).statusCode).toBe(409);
    await post(`/curation/${id}/revoke`, { reason: "o publisher voltou" });
    expect((await publishFacts()).map((f) => f.state)).toEqual(["inferred"]);
  });

  test("fato observado não se confirma nem se rejeita", async () => {
    await build();
    const hosted = { relation: { type: "HOSTED_IN", from: COMP, to: REPO }, reason: "x" };
    const reject = await post("/curation/reject", hosted);
    expect(reject.statusCode).toBe(409);
    expect(reject.json<{ error: string }>().error).toContain("build-manifest");
    expect((await post("/curation/confirm", hosted)).statusCode).toBe(409);
    expect((await post("/curation/confirm", { relation: { type: "PUBLISHES", from: COMP, to: TOPIC }, reason: "x" })).statusCode).toBe(404);
  });

  test("rejeitar a existência de um nó inferido o deixa fora do retrato", async () => {
    await agent(false);
    expect(await nodeStatus(TOPIC)).toBe("current");
    const res = await post("/curation/reject", { node: TOPIC, reason: "não existe" });
    expect(res.statusCode).toBe(201);
    expect(await nodeStatus(TOPIC)).toBe("stale");
    await agent(false);
    expect(await nodeStatus(TOPIC)).toBe("stale");
  });

  test("pedido sem alvo ou com os dois é 400; a fonte curadoria não carrega", async () => {
    expect((await post("/curation/confirm", { reason: "x" })).statusCode).toBe(400);
    expect((await post("/curation/confirm", { ...publishes, node: TOPIC, reason: "x" })).statusCode).toBe(400);
    const ingest = await post("/ingest", { source: "curadoria", observedAt: nextTime(), nodes: [] });
    expect(ingest.statusCode).toBe(422);
  });

  test("um token de serviço não decide", async () => {
    const withToken = await buildApp({ db, logger: silentLogger, auth: { ingestToken: "segredo" } });
    try {
      await build();
      const res = await withToken.inject({
        method: "POST",
        url: "/v1/curation/confirm",
        payload: { ...publishes, reason: "x" },
        headers: { authorization: "Bearer segredo" },
      });
      expect(res.statusCode).toBe(403);
    } finally {
      await withToken.close();
    }
  });

  test("a mescla de nós leva a rejeição para o nó que fica", async () => {
    await build();
    await agent();
    await post("/curation/reject", { ...publishes, reason: "código morto" });
    await post("/ingest", {
      source: "service-catalog",
      scope: { catalog: "shop" },
      observedAt: nextTime(),
      nodes: [{ key: "component:orders", type: "Component", evidence: "catalog-info.yaml" }],
    });
    await post("/nodes/merge", { from: COMP, into: "component:orders", reason: "mesmo serviço", actor: "teste" });
    // O agente continua usando a chave antiga, que agora é apelido: a rejeição segue valendo.
    await agent();
    const { records } = await db.read(
      `MATCH (:Node {key: 'component:orders'})-[r:PUBLISHES {state: 'inferred', status: 'current'}]->() RETURN r.rejectedBy AS by`,
    );
    expect(records.map((r) => r.get("by"))).toEqual([expect.any(String)]);
  });
});
