import { ApiError } from "../../errors";
import type { FactChange } from "../../ingest/changes";
import type { SnapshotState } from "../../model/model";
import { toNodeRef } from "../facts";
import type { CurationRow, GraphReader } from "../reader";
import { MAX_LIST, parseScope } from "./shared";

type Decision = { id: string; kind: "confirm" | "reject"; by: string; reason: string; at: string };

const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

/** A decisão vale para o fato da mudança: o mesmo nó, ou a mesma relação com a mesma identidade. */
function decides(c: CurationRow, f: FactChange): boolean {
  if (f.node) return c.node === f.node.key;
  if (!f.relation || !c.relation) return false;
  const r = f.relation;
  if (c.relation.type !== r.type || c.relation.from !== r.from || c.relation.to !== r.to) return false;
  const names = new Set([...Object.keys(c.relation.identity), ...Object.keys(r.identity ?? {})]);
  return [...names].every((p) => same(c.relation!.identity[p], r.identity?.[p]));
}

/**
 * O que uma carga mudou: a carga (fonte, escopo, estado, contagens), a anterior do mesmo escopo, com que foi
 * comparada, e as mudanças (o que entrou, mudou e virou stale), cada uma com a decisão vigente da curadoria sobre o
 * fato, quando há, e os nós citados. Carga anterior ao registro das mudanças vem com `recorded: false`.
 */
export async function loadGet(r: GraphReader, id: string, opts: { limit?: number } = {}) {
  const limit = Math.min(Math.max(opts.limit ?? MAX_LIST, 1), MAX_LIST);
  const l = await r.loadRow(id);
  if (!l) throw new ApiError(404, `Carga "${id}" não existe`);

  const all: FactChange[] | null = typeof l.changes === "string" ? JSON.parse(l.changes) : null;
  const shown = (all ?? []).slice(0, limit);
  const keys = [...new Set(shown.flatMap((c) => (c.node ? [c.node.key] : c.relation ? [c.relation.from, c.relation.to] : [])))];
  const [previous, nodes, curations] = await Promise.all([
    r.previousLoadRow(l.source as string, l.scopeKey as string, l.receivedAt as string),
    keys.length > 0 ? r.nodeStatusRows(keys) : [],
    keys.length > 0 ? r.activeCurationRows(keys) : [],
  ]);

  const changes = shown.map((c) => {
    const d = curations.find((x) => decides(x, c));
    const decision: Decision | undefined = d && { id: d.id, kind: d.kind, by: d.by, reason: d.reason, at: d.at };
    return { ...c, ...(decision ? { decision } : {}) };
  });

  return {
    load: {
      id: l.id as string,
      source: l.source as string,
      scope: parseScope(l.scopeKey as string),
      observedAt: l.observedAt as string,
      receivedAt: l.receivedAt as string,
      ...(l.state ? { state: l.state as SnapshotState } : {}),
      counts: l.counts ? JSON.parse(l.counts as string) : {},
      ...(l.commit ? { commit: l.commit as string } : {}),
      ...(l.producer ? { producer: { name: l.producer as string, version: l.producerVersion as string } } : {}),
      ...(l.loadedBy ? { loadedBy: l.loadedBy as string } : {}),
      ...(l.retiredBy ? { retired: { by: l.retiredBy as string, reason: l.reason as string, evidence: l.evidence as string } } : {}),
    },
    ...(previous ? { previous } : {}),
    recorded: all !== null,
    total: all?.length ?? 0,
    ...(all && all.length > shown.length ? { truncated: true } : {}),
    nodes: nodes.map((n) => ({ ...toNodeRef(n.node), status: n.status as "current" | "stale" })),
    changes,
  };
}
