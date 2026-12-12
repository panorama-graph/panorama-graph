import { afterAll, beforeAll, beforeEach, describe, expect, test } from "vitest";
import type { FastifyInstance } from "fastify";
import { buildApp } from "../src/app";
import { createTestDb, resetDatabase, silentLogger } from "./setup";

/**
 * O que a versão 14 do modelo trouxe: `USES_TECHNOLOGY`, o banco, o broker e o cache que o código usa, pela tecnologia e
 * sem ambiente. "Quem usa o MongoDB" responde sem fonte de ambiente, e junta o que o código diz com a instância de um
 * ambiente quando ela existe.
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
type Rel = { type: string; from: string; to: string; props?: Record<string, unknown>; evidence?: string };
async function ingest(source: string, scope: Record<string, string>, nodes: Node[], relations: Rel[] = []) {
  const observedAt = new Date(Date.UTC(2026, 11, 1, 10, 0, clock++)).toISOString();
  const payload = { source, scope, state: "observed", evidenceBase: `${source}#`, observedAt, nodes, relations };
  const res = await app.inject({ method: "POST", url: "/v1/ingest", payload });
  expect(res.statusCode, res.body).toBe(200);
}
async function query(name: string, args: Record<string, unknown> = {}) {
  const res = await app.inject({ method: "POST", url: `/v1/queries/${name}`, payload: args });
  expect(res.statusCode, res.body).toBe(200);
  return res.json();
}
const component = (name: string): Node => ({ key: `component:${name}`, type: "Component", props: { name, kind: "service" } });
const hops = (path: { type: string; node: { key: string } }[]) => path.map((h) => `${h.type}>${h.node.key}`);

describe("USES_TECHNOLOGY", () => {
  beforeEach(async () => {
    // O código do catálogo diz que ele usa um MongoDB e publica num Kafka, sem dizer em que ambiente.
    await ingest("agent-code-analysis", { component: "catalog-api" }, [component("catalog-api")], [
      { type: "USES_TECHNOLOGY", from: "component:catalog-api", to: "tech:mongodb", props: { access: "read-write" }, evidence: "build.gradle:12" },
      { type: "USES_TECHNOLOGY", from: "component:catalog-api", to: "tech:kafka", props: { access: "write" }, evidence: "application.yaml:9" },
    ]);
    // Outro serviço só aparece no MongoDB pela instância de um ambiente.
    await ingest("service-config", { component: "orders-api", environment: "prod" }, [component("orders-api")], [
      { type: "USES_RESOURCE", from: "component:orders-api", to: "resource:prod/mongodb", props: { access: "read" } },
    ]);
    await ingest("k8s-infra", { cluster: "prod" }, [{ key: "resource:prod/mongodb", type: "Resource", props: { kind: "database-server" } }], [
      { type: "RUNS", from: "resource:prod/mongodb", to: "tech:mongodb", props: { version: "7.0" } },
    ]);
  });

  test("quem usa o MongoDB: o que o código diz e a instância de um ambiente", async () => {
    const { components } = await query("components_list", { technology: "mongodb" });
    const byKey = new Map(components.map((c: { key: string; matchedBy: { path: [] }[] }) => [c.key, hops(c.matchedBy[0].path)]));
    expect(byKey).toEqual(
      new Map([
        ["component:catalog-api", ["USES_TECHNOLOGY>tech:mongodb"]],
        ["component:orders-api", ["USES_RESOURCE>resource:prod/mongodb", "RUNS>tech:mongodb"]],
      ]),
    );
  });

  test("component_get traz a infraestrutura com o acesso e a fonte, e sem a cobertura de recursos", async () => {
    const res = await query("component_get", { component: "catalog-api" });
    expect(res.infrastructure.map((e: { node: { key: string }; facts: { props?: { access?: string }; source: string }[] }) => [e.node.key, e.facts[0].source])).toEqual([
      ["tech:kafka", "agent-code-analysis"],
      ["tech:mongodb", "agent-code-analysis"],
    ]);
    expect(res.resources).toEqual([]);
    expect(res.coverage?.resources).toBeUndefined();
  });

  test("a visão geral mostra a infraestrutura do componente", async () => {
    const { components } = await query("architecture_overview", { component: "catalog-api" });
    const catalog = components.find((c: { key: string }) => c.key === "component:catalog-api");
    expect(catalog.infrastructure.map((e: { key: string }) => e.key)).toEqual(["tech:kafka", "tech:mongodb"]);
  });

  test("a relação só liga componente a tecnologia", async () => {
    const observedAt = new Date().toISOString();
    const res = await app.inject({
      method: "POST",
      url: "/v1/ingest",
      payload: {
        source: "agent-code-analysis",
        scope: { component: "catalog-api" },
        evidenceBase: "x#",
        observedAt,
        nodes: [component("catalog-api")],
        relations: [{ type: "USES_TECHNOLOGY", from: "component:catalog-api", to: "resource:prod/mongodb" }],
      },
    });
    expect(res.statusCode).toBe(422);
  });
});
