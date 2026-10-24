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
const nextTime = () => new Date(Date.UTC(2026, 8, 29, 10, 0, clock++)).toISOString();
const ingest = (body: Record<string, unknown>) =>
  app.inject({ method: "POST", url: "/v1/ingest", payload: { observedAt: nextTime(), ...body } });
const alias = (key: string, alias: string) =>
  app.inject({ method: "POST", url: `/v1/nodes/${encodeURIComponent(key)}/aliases`, payload: { alias, reason: "nome antigo" } });
const merge = (from: string, into: string) =>
  app.inject({ method: "POST", url: "/v1/nodes/merge", payload: { from, into, reason: "mesmo serviço" } });

const PCA = "component:product-catalog-api";
const OLD = "component:product-catalog";

async function seedGitlab() {
  await ingest({
    source: "gitlab",
    evidenceBase: "gitlab:",
    nodes: [{ key: PCA, type: "Component", props: { name: "product-catalog-api", kind: "service" } }],
    relations: [{ type: "HOSTED_IN", from: PCA, to: "repo:gitlab/acme/credito/product-catalog-api" }],
  });
}

const pactLoad = () =>
  ingest({
    source: "pact-broker",
    scope: { participant: "loan-simulation-api" },
    evidenceBase: "pact:",
    relations: [{ type: "PROVIDES", from: OLD, to: "api:product-catalog-api/http" }],
  });

async function node(key: string) {
  const { records } = await db.read(
    `MATCH (n:Node {key: $key})
     RETURN n.key AS key, properties(n) AS props,
            [(a:Alias)-[:ALIAS_OF]->(n) | a.key] AS aliases,
            [(n)-[r]->(x:Node) | type(r) + '>' + x.key + '@' + r.source] AS out`,
    { key },
  );
  return records[0]?.toObject();
}

describe("apelidos", () => {
  test("apelido faz a carga cair no nó canônico", async () => {
    await seedGitlab();
    const res = await alias(PCA, OLD);
    expect(res.statusCode).toBe(201);
    expect((await alias(PCA, OLD)).statusCode).toBe(200);

    expect((await pactLoad()).statusCode).toBe(200);
    expect(await node(OLD)).toBeUndefined();
    expect((await node(PCA))!.out).toContain("PROVIDES>api:product-catalog-api/http@pact-broker");
  });

  test("resolve o nó pelo próprio apelido", async () => {
    await seedGitlab();
    await alias(PCA, OLD);
    const res = await alias(OLD, "component:pca");
    expect(res.statusCode).toBe(201);
    expect(res.json<{ key: string }>().key).toBe(PCA);
  });

  test("colisões e erros", async () => {
    await seedGitlab();
    await pactLoad(); // cria OLD como nó referenciado
    expect((await alias(PCA, OLD)).statusCode).toBe(409); // já é nó: pede merge
    expect((await alias(PCA, "repo:x")).statusCode).toBe(422); // tipo diferente
    expect((await alias(PCA, "sem-prefixo")).statusCode).toBe(422);
    expect((await alias("component:nao-existe", "component:y")).statusCode).toBe(404);
    expect((await alias(PCA, PCA)).statusCode).toBe(409);

    await alias(PCA, "component:pca");
    expect((await alias(OLD, "component:pca")).statusCode).toBe(409); // apelido de outro nó
  });
});

describe("mescla", () => {
  test("move relações e afirmações, vira apelido e é auditada", async () => {
    await seedGitlab();
    await pactLoad();
    await ingest({
      source: "service-config",
      evidenceBase: "helm:",
      relations: [{ type: "CONSUMES", from: "component:loan-simulation-api", to: "api:product-catalog-api/http" }],
      nodes: [{ key: OLD, type: "Component", props: { description: "Catálogo de produtos" } }],
    });

    const res = await merge(OLD, PCA);
    expect(res.statusCode).toBe(200);
    const body = res.json<{ actor: string; relations: { moved: number }; claims: { moved: number }; aliases: string[] }>();
    expect(body.actor).toBe("Anônimo");
    expect(body.relations.moved).toBe(1);
    expect(body.claims.moved).toBe(1);
    expect(body.aliases).toEqual([OLD]);

    expect(await node(OLD)).toBeUndefined();
    const n = (await node(PCA))!;
    expect(n.aliases).toEqual([OLD]);
    expect(n.props).toMatchObject({ name: "product-catalog-api", description: "Catálogo de produtos" });
    expect(n.out).toContain("PROVIDES>api:product-catalog-api/http@pact-broker");

    const audit = await db.read(`MATCH (m:Merge)-[:MERGED_INTO]->(:Node {key: $key}) RETURN m.from AS from, m.actor AS actor, m.actorKind AS kind`, { key: PCA });
    expect(audit.records[0].toObject()).toEqual({ from: OLD, actor: "Anônimo", kind: "anonymous" });

    // A próxima carga com o nome antigo mantém a mesma afirmação.
    const again = (await pactLoad()).json<{ counts: { relations: { unchanged: number; created: number } } }>();
    expect(again.counts.relations).toMatchObject({ unchanged: 1, created: 0 });
  });

  test("afirmação repetida depois da mescla fica só a mais recente", async () => {
    const rel = (from: string) => ({ type: "PROVIDES", from, to: "api:product-catalog-api/http" });
    await ingest({ source: "openapi", scope: { c: "1" }, evidenceBase: "old:", relations: [rel(OLD)] });
    await ingest({ source: "openapi", scope: { c: "1" }, evidenceBase: "new:", relations: [rel(PCA)] });
    // A segunda carga deixou a primeira stale; a mescla junta as duas afirmações da mesma fonte e escopo.
    const res = await merge(OLD, PCA);
    expect(res.json<{ relations: { deduplicated: number } }>().relations.deduplicated).toBe(1);
    const { records } = await db.read(`MATCH (:Node {key: $key})-[r:PROVIDES]->() RETURN r.evidence AS e, r.status AS s`, { key: PCA });
    expect(records.map((r) => r.toObject())).toEqual([{ e: "new:", s: "current" }]);
  });

  test("recusa tipos diferentes, o mesmo nó e nó inexistente", async () => {
    await seedGitlab();
    await alias(PCA, OLD);
    expect((await merge(PCA, "repo:gitlab/acme/credito/product-catalog-api")).statusCode).toBe(422);
    expect((await merge(OLD, PCA)).statusCode).toBe(422);
    expect((await merge("component:nao-existe", PCA)).statusCode).toBe(404);
  });

  test("quem pede é a identidade da requisição: o actor do corpo é ignorado, e um token de serviço não mescla", async () => {
    await seedGitlab();
    await ingest({ source: "service-config", evidenceBase: "helm:", nodes: [{ key: OLD, type: "Component", props: {} }] });
    const old = await app.inject({ method: "POST", url: "/v1/nodes/merge", payload: { from: OLD, into: PCA, reason: "x", actor: "outra pessoa" } });
    expect(old.json<{ actor: string }>()).toMatchObject({ actor: "Anônimo" });

    const withToken = await buildApp({ db, logger: silentLogger, auth: { ingestToken: "segredo" } });
    try {
      const headers = { authorization: "Bearer segredo" };
      await withToken.inject({ method: "POST", url: "/v1/ingest", headers, payload: { source: "x", observedAt: nextTime(), evidenceBase: "x:", nodes: [{ key: "component:b", type: "Component", props: {} }] } });
      const res = await withToken.inject({ method: "POST", url: "/v1/nodes/merge", headers, payload: { from: "component:b", into: PCA, reason: "x" } });
      expect(res.statusCode).toBe(403);
      // O apelido não é decisão: o serviço registra, e fica em nome dele.
      const a = await withToken.inject({ method: "POST", url: `/v1/nodes/${encodeURIComponent(PCA)}/aliases`, headers, payload: { alias: "component:pca" } });
      expect(a.statusCode).toBe(201);
    } finally {
      await withToken.close();
    }
    const { records } = await db.read(`MATCH (a:Alias {key: "component:pca"}) RETURN a.by AS by, a.byKind AS kind`);
    expect(records[0].toObject()).toEqual({ by: "Token de ingestão", kind: "service" });
  });

  test("a mescla e os apelidos têm CORS: quem decide é a pessoa no console", async () => {
    const ORIGIN = "http://localhost:5173";
    const cors = await buildApp({ db, logger: silentLogger, corsOrigins: [ORIGIN] });
    try {
      for (const url of ["/v1/nodes/merge", `/v1/nodes/${encodeURIComponent(PCA)}/aliases`]) {
        const preflight = await cors.inject({ method: "OPTIONS", url, headers: { origin: ORIGIN, "access-control-request-method": "POST" } });
        expect(preflight.statusCode).toBe(204);
        expect(preflight.headers["access-control-allow-origin"]).toBe(ORIGIN);
      }
    } finally {
      await cors.close();
    }
  });
});

describe("POST /nodes/{key}/retire", () => {
  const X = "component:x-api";
  const Y = "component:y-api";
  const API = "api:x-api/http";
  const EP = "endpoint:x-api/GET /x";
  const REPO = "repo:gitlab/acme/x-api";
  const OWN = "topic:x-only";
  const SHARED = "topic:shared";
  const retire = (key: string, body: Record<string, unknown>) =>
    app.inject({ method: "POST", url: `/v1/nodes/${encodeURIComponent(key)}/retire`, payload: { reason: "removido", evidence: "ticket 9", ...body } });
  const status = async (key: string) => (await db.read(`MATCH (n:Node {key: $key}) RETURN n.status AS s`, { key })).records[0]?.get("s");
  const catalog = () =>
    ingest({
      source: "service-catalog",
      scope: { catalog: "acme" },
      evidenceBase: "catalog:",
      nodes: [X, Y].map((key) => ({ key, type: "Component", props: { kind: "service" }, evidence: key })),
    });

  async function seed() {
    await ingest({
      source: "build-manifest",
      scope: { component: "x-api" },
      evidenceBase: "x-api@abc:",
      nodes: [
        { key: X, type: "Component", props: { kind: "service" }, evidence: "manifest.json" },
        { key: API, type: "Api", evidence: "openapi.yaml" },
        { key: EP, type: "Endpoint", evidence: "openapi.yaml" },
      ],
      relations: [
        { type: "HOSTED_IN", from: X, to: REPO, evidence: "manifest.json" },
        { type: "PROVIDES", from: X, to: API, evidence: "openapi.yaml" },
        { type: "HAS_ENDPOINT", from: API, to: EP, evidence: "openapi.yaml" },
        { type: "PUBLISHES", from: X, to: OWN, evidence: "asyncapi.yaml" },
        { type: "PUBLISHES", from: X, to: SHARED, evidence: "asyncapi.yaml" },
      ],
    });
    await ingest({
      source: "build-manifest",
      scope: { component: "y-api" },
      evidenceBase: "y-api@abc:",
      nodes: [{ key: Y, type: "Component", props: { kind: "service" }, evidence: "manifest.json" }],
      relations: [
        { type: "PUBLISHES", from: Y, to: SHARED, evidence: "asyncapi.yaml" },
        { type: "CALLS", from: Y, to: EP, evidence: "XClient.java" },
      ],
    });
    await catalog();
  }

  test("node_parts: o que só existe por causa do nó, em profundidade; o que outro dono afirma fica", async () => {
    await seed();
    const res = await app.inject({ method: "POST", url: "/v1/queries/node_parts", payload: { node: X } });
    const parts = res.json<{ parts: { key: string; via: string; of: string }[] }>().parts.map((p) => [p.key, p.via, p.of]);
    expect(parts.sort()).toEqual(
      [
        [API, "PROVIDES", X],
        [EP, "HAS_ENDPOINT", API],
        [REPO, "HOSTED_IN", X],
        [OWN, "PUBLISHES", X],
      ].sort(),
    );
  });

  test("o nó e as partes escolhidas viram stale em todas as fontes; o que outro afirma continua; fica registrado", async () => {
    await seed();
    const res = await retire(X, { parts: [API, EP, REPO, OWN] });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ node: X, parts: [API, EP, REPO, OWN], by: "Anônimo" });

    for (const key of [X, API, EP, REPO, OWN]) expect(await status(key)).toBe("stale");
    expect(await status(SHARED)).toBe("current");
    expect(await status(Y)).toBe("current");
    // A chamada de y-api ao endpoint que acabou também deixa de valer.
    const calls = await db.read(`MATCH (:Node {key: $y})-[r:CALLS]->() RETURN r.status AS s`, { y: Y });
    expect(calls.records[0].get("s")).toBe("stale");

    const { records } = await db.read(
      `MATCH (x:Retirement)-[:RETIRED]->(n:Node) RETURN x.node AS node, x.by AS by, x.byKind AS kind, x.reason AS reason, count(n) AS nodes`,
    );
    expect(records[0].toObject()).toMatchObject({ node: X, by: "Anônimo", kind: "anonymous", reason: "removido", nodes: 5 });
  });

  test("a próxima carga que ainda afirma o nó o traz de volta, e só ele", async () => {
    await seed();
    await retire(X, { parts: [API, EP, REPO, OWN] });
    const again = await catalog();
    expect(again.json<{ changes: { change: string; node?: { key: string }; before?: { status?: string } }[] }>().changes).toContainEqual(
      expect.objectContaining({ change: "updated", node: expect.objectContaining({ key: X }), before: { status: "stale" } }),
    );
    expect(await status(X)).toBe("current");
    expect(await status(API)).toBe("stale");
  });

  test("sem as partes, só o nó; chave que não é parte é 422; um token de serviço não aposenta", async () => {
    await seed();
    expect((await retire(X, { parts: [Y] })).statusCode).toBe(422);
    expect((await retire(X, {})).statusCode).toBe(200);
    expect(await status(X)).toBe("stale");
    expect(await status(REPO)).toBe("stale"); // só tinha a relação com o x-api
    expect(await status(API)).toBe("current"); // a fonte ainda afirma a API

    const withToken = await buildApp({ db, logger: silentLogger, auth: { ingestToken: "segredo" } });
    try {
      const res = await withToken.inject({
        method: "POST",
        url: `/v1/nodes/${encodeURIComponent(Y)}/retire`,
        headers: { authorization: "Bearer segredo" },
        payload: { reason: "x", evidence: "y" },
      });
      expect(res.statusCode).toBe(403);
    } finally {
      await withToken.close();
    }
  });
});
