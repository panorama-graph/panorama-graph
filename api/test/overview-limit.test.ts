import { afterAll, beforeAll, describe, expect, test } from "vitest";
import type { FastifyInstance } from "fastify";
import { buildApp } from "../src/app";
import { MAX_LIST } from "../src/query/handlers/shared";
import { createTestDb, resetDatabase, silentLogger } from "./setup";

/** A visão geral devolve até MAX_LIST componentes, e diz quando há mais. */

const db = createTestDb();
let app: FastifyInstance;
const key = (i: number) => `component:c${String(i).padStart(4, "0")}`;

beforeAll(async () => {
  app = await buildApp({ db, logger: silentLogger });
  await resetDatabase(db);
});
afterAll(async () => {
  await app.close();
  await db.close();
});

/** `count` componentes num domínio; o último, também num domínio pequeno. */
async function load(count: number, second: number) {
  const payload = {
    source: "service-catalog",
    evidenceBase: "catalog#",
    observedAt: new Date(Date.UTC(2026, 9, 1, 10, 0, second)).toISOString(),
    nodes: Array.from({ length: count }, (_, i) => ({ key: key(i), type: "Component", props: { name: `c${i}` } })),
    relations: [
      { type: "PART_OF", from: "system:pequeno", to: "domain:pequeno" },
      { type: "PART_OF", from: "system:grande", to: "domain:grande" },
      ...Array.from({ length: count }, (_, i) => ({ type: "PART_OF", from: key(i), to: "system:grande" })),
      { type: "PART_OF", from: key(count - 1), to: "system:pequeno" },
    ],
  };
  const res = await app.inject({ method: "POST", url: "/v1/ingest", payload });
  expect(res.statusCode, res.body).toBe(200);
}
async function overview(args: Record<string, unknown> = {}) {
  const res = await app.inject({ method: "POST", url: "/v1/queries/architecture_overview", payload: args });
  expect(res.statusCode, res.body).toBe(200);
  return res.json();
}

describe("limite da visão geral", () => {
  test("no limite, vêm todos e não há aviso", async () => {
    await load(MAX_LIST, 0);
    const all = await overview();
    expect(all.components).toHaveLength(MAX_LIST);
    expect(all).not.toHaveProperty("truncated");
  });

  test("acima dele, vem o aviso, também num recorte grande; o recorte pequeno mostra o que ficou de fora", async () => {
    await load(MAX_LIST + 1, 1);
    const last = key(MAX_LIST);
    for (const args of [{}, { domain: "domain:grande" }]) {
      const cut = await overview(args);
      expect(cut.truncated).toBe(true);
      expect(cut.components).toHaveLength(MAX_LIST);
      expect(cut.components.map((c: { key: string }) => c.key)).not.toContain(last);
    }
    const small = await overview({ domain: "domain:pequeno" });
    expect(small).not.toHaveProperty("truncated");
    expect(small.components.map((c: { key: string }) => c.key)).toEqual([last]);
  });
});
