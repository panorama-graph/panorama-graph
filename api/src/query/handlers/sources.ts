import { NODE_TYPE_NAMES, RELATION_TYPE_NAMES, relationSpec, type NodeType, type RelationType, type SnapshotState } from "../../model/model";
import { groupEdges, toNodeRef, type Edge, type Fact, type NodeRef } from "../facts";
import type { GraphReader } from "../reader";
import { resolveRef } from "../resolveRef";
import { COVERAGE, coverage, MAX_LIST, parseScope } from "./shared";

/** Um escopo carregado por uma fonte, com o último retrato. */
export type ScopeStatus = {
  scope: Record<string, string>;
  lastObservedAt: string;
  /** `inferred`: o último retrato veio de um agente de IA, e as afirmações dele são contexto até alguém confirmar. */
  state: SnapshotState;
  receivedAt?: string;
  counts?: Record<string, unknown>;
  retired?: { by: string; reason: string };
  /** De que versão de um componente é o retrato do escopo; `frozen`: retrato congelado daquele commit. */
  revision?: { component: string; commit: string; version?: string; frozen: boolean };
  /** Quem montou o último retrato do escopo, e em que versão. */
  producer?: { name: string; version: string };
};

/**
 * Cobertura das fontes: por fonte, os escopos com a data e as contagens do último retrato (e quem aposentou,
 * se for o caso); as cargas mais recentes; e, para cada tipo de fato que responde perguntas comuns, quais
 * fontes o publicam hoje.
 */
export async function sourcesStatus(r: GraphReader, opts: { source?: string; limit?: number; changedOnly?: boolean } = {}) {
  const limit = Math.min(Math.max(opts.limit ?? 50, 1), MAX_LIST);
  const source = opts.source ?? null;
  const bySource = new Map<string, { source: string; lastObservedAt: string; scopes: ScopeStatus[] }>();
  for (const row of await r.scopeRows(source)) {
    const scope: ScopeStatus = {
      scope: parseScope(row.scopeKey),
      lastObservedAt: row.lastObservedAt,
      state: row.state,
      ...(row.receivedAt ? { receivedAt: row.receivedAt } : {}),
      ...(row.counts ? { counts: JSON.parse(row.counts) } : {}),
      ...(row.retiredBy ? { retired: { by: row.retiredBy, reason: row.reason as string } } : {}),
      ...(row.revisionOf && row.commit
        ? {
            revision: {
              component: row.revisionOf,
              commit: row.commit,
              ...(row.version ? { version: row.version } : {}),
              frozen: row.frozen,
            },
          }
        : {}),
      ...(row.producer ? { producer: { name: row.producer, version: row.producerVersion as string } } : {}),
    };
    const entry = bySource.get(row.source) ?? { source: row.source, lastObservedAt: "", scopes: [] };
    entry.scopes.push(scope);
    if (scope.lastObservedAt > entry.lastObservedAt) entry.lastObservedAt = scope.lastObservedAt;
    bySource.set(row.source, entry);
  }

  const loads = (await r.loadRows(source, limit, opts.changedOnly ?? false)).map((l) => ({
    id: l.id as string,
    source: l.source as string,
    scope: parseScope(l.scopeKey),
    observedAt: l.observedAt as string,
    receivedAt: l.receivedAt as string,
    ...(l.state ? { state: l.state as SnapshotState } : {}),
    counts: l.counts ? JSON.parse(l.counts as string) : {},
    ...(l.loadedBy ? { loadedBy: l.loadedBy as string } : {}),
    ...(l.retiredBy ? { retired: { by: l.retiredBy as string, reason: l.reason as string, evidence: l.evidence as string } } : {}),
  }));

  const kinds = Object.keys(COVERAGE) as (keyof typeof COVERAGE)[];
  const factCoverage = await Promise.all(kinds.map(async (k) => ({ kind: k, ...(await coverage(r, k)) })));
  return {
    sources: [...bySource.values()].map((e) => ({ ...e, scopeCount: e.scopes.length })),
    loads,
    coverage: factCoverage,
  };
}

/**
 * Fontes que discordam. `props`: a mesma relação, com valores diferentes em `props` (as propriedades em
 * disputa). `targets`: uma relação de alvo único com mais de um alvo, um Edge por alvo.
 */
export type Divergence = {
  kind: "props" | "targets";
  type: RelationType;
  from: NodeRef;
  props?: string[];
  edges: Edge[];
};

/**
 * Relações que deviam ter um alvo só, a partir destes tipos de nó: um componente tem um dono, um sistema, um
 * repositório e um tipo; um canal, um dono e um tipo. Mais de um alvo vigente é divergência entre fontes (ou dentro de uma), não modelagem.
 */
const SINGLE_TARGET: [RelationType, NodeType[]][] = [
  ["OWNED_BY", ["Component", "System", "Domain", "Api", "Channel"]],
  ["PART_OF", ["Component", "System", "Group", "Domain", "ComponentType"]],
  ["HOSTED_IN", ["Component"]],
  ["OF_TYPE", ["Component", "Channel"]],
];

/** Propriedades a que as afirmações dão valores diferentes. Afirmação que não fala da propriedade não conta. */
function divergentProps(facts: Fact[]): string[] {
  const values = new Map<string, Set<string>>();
  for (const f of facts) {
    for (const [p, v] of Object.entries(f.props ?? {})) {
      values.set(p, (values.get(p) ?? new Set()).add(JSON.stringify(v)));
    }
  }
  return [...values].filter(([, vs]) => vs.size > 1).map(([p]) => p).sort();
}

/**
 * Onde as fontes discordam, no retrato atual. Dois casos: `props`, a mesma relação lógica com afirmações que dão
 * valores diferentes à mesma propriedade (ex.: versão); `targets`, uma relação que devia ter um alvo só (dono,
 * sistema, repositório) com alvos diferentes. Cada item traz as afirmações de todas as fontes.
 */
export async function factDivergences(r: GraphReader, opts: { relationType?: RelationType; node?: string; limit?: number } = {}) {
  const limit = Math.min(Math.max(opts.limit ?? 200, 1), MAX_LIST);
  const key = opts.node ? (await resolveRef(r, opts.node, NODE_TYPE_NAMES)).key : null;
  const items: Divergence[] = [];

  const propTypes = RELATION_TYPE_NAMES.filter(
    (t) => (!opts.relationType || t === opts.relationType) && Object.keys(relationSpec(t).props).length > relationSpec(t).identityProps.length,
  );
  for (const type of propTypes) {
    for (const row of await r.repeatedRelationRows(type, [...relationSpec(type).identityProps], key)) {
      const [edge] = groupEdges(row.rels.map((rel) => ({ type, node: row.node, rel })), "out");
      const props = divergentProps(edge.facts);
      if (props.length > 0) items.push({ kind: "props", type, from: toNodeRef(row.from), props, edges: [edge] });
    }
  }

  for (const [type, fromTypes] of SINGLE_TARGET) {
    if (opts.relationType && opts.relationType !== type) continue;
    for (const row of await r.multiTargetRows(type, fromTypes, key)) {
      items.push({ kind: "targets", type, from: toNodeRef(row.from), edges: groupEdges(row.rows.map((x) => ({ type, ...x })), "out") });
    }
  }

  items.sort((a, b) => a.from.key.localeCompare(b.from.key) || a.type.localeCompare(b.type));
  return { count: Math.min(items.length, limit), truncated: items.length > limit, divergences: items.slice(0, limit) };
}
