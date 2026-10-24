import { describe, expect, test } from "vitest";
import { awaitsDecision, changeFact, curationTarget, loadGraph } from "../src/lib/loads";
import type { LoadChange, LoadGet } from "../src/lib/types";

const COMP = "component:idp-api";
const DS = "dataset:idp-api/components";
const OTHER = "dataset:loan-simulation-api/simulations";

const created: LoadChange = { change: "created", node: { key: DS, type: "Dataset" }, state: "inferred", evidence: "001.sql#L1" };
const writes: LoadChange = {
  change: "updated",
  relation: { type: "WRITES", from: COMP, to: OTHER },
  state: "inferred",
  evidence: "jobs.ts#L119",
  before: { evidence: "jobs.ts#L100" },
};
const gone: LoadChange = { change: "stale", relation: { type: "READS", from: COMP, to: DS }, state: "inferred", evidence: "store.ts#L3" };

const data: LoadGet = {
  load: { id: "l1", source: "data-access", scope: { component: "idp-api" }, observedAt: "2026-10-24T21:30:00Z", receivedAt: "2026-10-24T21:31:00Z", state: "inferred", counts: {} },
  recorded: true,
  total: 3,
  nodes: [
    { key: COMP, type: "Component", name: "idp-api", kind: "service", status: "current" },
    { key: DS, type: "Dataset", name: "components", status: "current" },
  ],
  changes: [created, writes, gone],
};

describe("o que a carga mudou", () => {
  test("espera decisão só o inferido que entrou ou mudou e ninguém decidiu", () => {
    expect([created, writes, gone].map(awaitsDecision)).toEqual([true, true, false]);
    expect(awaitsDecision({ ...created, state: "observed" })).toBe(false);
    expect(awaitsDecision({ ...created, decision: { id: "c", kind: "reject", by: "Helena", reason: "x", at: "2026" } })).toBe(false);
  });

  test("o alvo da curadoria é o nó ou a relação, com a identidade quando há", () => {
    expect(curationTarget(created)).toEqual({ node: DS });
    expect(curationTarget(writes)).toEqual({ relation: { type: "WRITES", from: COMP, to: OTHER } });
    const deployed: LoadChange = { ...writes, relation: { type: "DEPLOYED_IN", from: COMP, to: "env:dev", identity: { commit: "abc" } } };
    expect(curationTarget(deployed)).toEqual({ relation: { type: "DEPLOYED_IN", from: COMP, to: "env:dev", identity: { commit: "abc" } } });
  });

  test("a afirmação da mudança é a da fonte da carga, stale quando saiu", () => {
    expect(changeFact(gone, data.load)).toMatchObject({ source: "data-access", status: "stale", state: "inferred", scope: { component: "idp-api" } });
    expect(changeFact(created, data.load).status).toBe("current");
  });

  test("o grafo marca o nó que mudou e as relações, e esmaece o nó que não existe mais", () => {
    const { nodes, edges } = loadGraph(data);
    expect(nodes.map((n) => [n.key, n.mark ?? null, n.stale ?? false])).toEqual([
      [DS, "created", false],
      [COMP, null, false],
      [OTHER, null, true],
    ]);
    expect(nodes.find((n) => n.key === COMP)).toMatchObject({ type: "Component", caption: "Componente · service" });
    expect(nodes.find((n) => n.key === DS)?.type).toBeUndefined();
    expect(edges.map((e) => [e.from, e.to, e.mark])).toEqual([
      [COMP, OTHER, "updated"],
      [COMP, DS, "stale"],
    ]);
    expect(edges[0].facts?.sections[0].facts[0]).toMatchObject({ source: "data-access", evidence: "jobs.ts#L119" });
  });

  test("as relações entre os mesmos nós viram uma seta, com os tipos no rótulo", () => {
    const owns: LoadChange = { change: "created", relation: { type: "OWNS_DATA", from: COMP, to: DS }, state: "inferred", evidence: "001.sql#L1" };
    const { edges } = loadGraph({ ...data, changes: [owns, gone] });
    expect(edges).toHaveLength(1);
    expect(edges[0]).toMatchObject({ label: "Dono da estrutura de · Lê", mark: "updated" });
    expect(edges[0].facts?.sections.map((x) => x.label)).toEqual(["Dono da estrutura de (OWNS_DATA): entrou", "Lê (READS): saiu"]);
  });
});
