import { mergeFacts, relFact, toNodeRef, type Fact, type NodeRef } from "../facts";
import type { Dir, GraphReader } from "../reader";
import { resolveRef } from "../resolveRef";
import { resolveView, stampVersions, type Vis } from "../view";
import { environmentOf, MAX_DEPTH, nodeRefs, type StaleOpt } from "./shared";

export type DependencyEdge = {
  /** `from` depende de `to`. */
  from: string;
  to: string;
  /**
   * Como: CONSUMES (pela API), CALLS (pelo endpoint) ou SUBSCRIBES (pelo tópico que `to` publica). Em CALLS, `api` é
   * a API de `to` que tem o endpoint (HAS_ENDPOINT) e `endpoint`, o método e o caminho dele.
   */
  via: { type: "CONSUMES" | "CALLS" | "SUBSCRIBES"; node: NodeRef; api?: NodeRef; endpoint?: { method?: string; path?: string } };
  /** Afirmações da ponta de quem depende (CONSUMES, CALLS, SUBSCRIBES) e da de quem oferece (PROVIDES, PUBLISHES). */
  facts: { dependent: Fact[]; provider: Fact[] };
};

/** Um salto de um caminho de dependência: `from` depende de `to`, por uma ou mais vias (API, endpoints, tópico). */
export type DependencyHop = {
  from: string;
  to: string;
  via: { type: DependencyEdge["via"]["type"]; node: NodeRef; api?: NodeRef; facts: DependencyEdge["facts"] }[];
};

const MAX_PATHS = 10;

/**
 * Dependências entre componentes, derivadas das relações lógicas: A depende de B quando A consome
 * uma API de B, chama um endpoint de uma API de B, ou assina um tópico que B publica.
 * `out`: de que o componente depende; `in`: quem depende dele. Percorre até `depth` níveis.
 */
export async function componentDependencies(
  r: GraphReader,
  ref: string,
  opts: { direction?: "out" | "in" | "both"; depth?: number } & StaleOpt = {},
) {
  const direction = opts.direction ?? "out";
  const depth = Math.min(Math.max(opts.depth ?? 1, 1), MAX_DEPTH);
  const s = await resolveView(r, opts);
  const { key: root } = await resolveRef(r, ref, ["Component"]);
  const t = await traverse(r, root, direction === "both" ? ["out", "in"] : [direction], depth, s);
  const refs = await nodeRefs(r, [...t.levels.keys()]);
  return stampVersions({
    ...environmentOf(s),
    root,
    direction,
    depth,
    components: [...t.levels].map(([key, level]) => ({ ...refs.get(key)!, level })),
    edges: [...t.edges.values()],
  }, s);
}

/**
 * O mesmo percurso, mas o resultado são só os componentes de um `kind` (ex.: os componentes web que dependem de X),
 * cada um com os caminhos mais curtos até a raiz no sentido da dependência (web → bff → serviço).
 * O percurso passa por componentes de qualquer tipo. Vazio vem com a cobertura daquele kind no grafo.
 */
export async function componentDependenciesOfKind(
  r: GraphReader,
  ref: string,
  opts: { kind: string; direction?: "out" | "in" | "both"; depth?: number } & StaleOpt,
) {
  const direction = opts.direction ?? "out";
  const depth = Math.min(Math.max(opts.depth ?? 1, 1), MAX_DEPTH);
  const s = await resolveView(r, opts);
  const { key: root } = await resolveRef(r, ref, ["Component"]);
  const t = await traverse(r, root, direction === "both" ? ["out", "in"] : [direction], depth, s);
  const refs = await nodeRefs(r, [...t.levels.keys()]);
  const components = [...t.levels]
    .filter(([key]) => key !== root && refs.get(key)!.kind === opts.kind)
    .map(([key, level]) => ({ ...refs.get(key)!, level, paths: t.paths(key) }));

  let coverage: { componentsOfKind: number; note: string } | undefined;
  if (components.length === 0) {
    const n = await r.countComponentsOfKind(opts.kind, s);
    coverage = {
      componentsOfKind: n,
      note:
        n === 0
          ? `Nenhum componente com kind "${opts.kind}" foi publicado no grafo. Vazio aqui quer dizer sem dados, não que não existe.`
          : `Há ${n} componente(s) "${opts.kind}" no grafo, mas nenhum ligado a ${root} em até ${depth} nível(is) nesta direção.`,
    };
  }
  return stampVersions({ ...environmentOf(s), root, direction, depth, kind: opts.kind, components, ...(coverage ? { coverage } : {}) }, s);
}

/**
 * Percurso em largura pelas dependências, a partir de `root`, nas direções pedidas. Guarda o menor nível de
 * cada componente, as arestas vistas e, por direção, de onde cada componente foi alcançado pela primeira vez,
 * para montar os caminhos mais curtos (até MAX_PATHS por componente).
 */
export async function traverse(r: GraphReader, root: string, dirs: Dir[], depth: number, s: Vis) {
  const edges = new Map<string, DependencyEdge>();
  const levels = new Map<string, number>([[root, 0]]);
  // Por direção: componente → (vizinho mais perto da raiz → salto).
  const preds = new Map<Dir, Map<string, Map<string, DependencyHop>>>();

  for (const dir of dirs) {
    const p = new Map<string, Map<string, DependencyHop>>();
    preds.set(dir, p);
    let frontier = [root];
    const visited = new Set([root]);
    for (let level = 1; level <= depth && frontier.length > 0; level++) {
      const fresh = new Set<string>();
      const stepEdges = await dependencyStep(r, frontier, dir, s);
      for (const e of stepEdges) {
        const reached = dir === "out" ? e.to : e.from;
        if (!visited.has(reached)) fresh.add(reached);
      }
      for (const e of stepEdges) {
        const id = JSON.stringify([e.from, e.to, e.via.type, e.via.node.key]);
        const known = edges.get(id);
        if (known) {
          mergeFacts(known.facts.dependent, e.facts.dependent);
          mergeFacts(known.facts.provider, e.facts.provider);
        } else {
          edges.set(id, e);
        }
        const reached = dir === "out" ? e.to : e.from;
        if (!fresh.has(reached)) continue;
        const prev = dir === "out" ? e.from : e.to;
        const byPrev = p.get(reached) ?? new Map<string, DependencyHop>();
        p.set(reached, byPrev);
        const hop = byPrev.get(prev) ?? { from: e.from, to: e.to, via: [] };
        byPrev.set(prev, hop);
        if (!hop.via.some((v) => v.type === e.via.type && v.node.key === e.via.node.key)) {
          hop.via.push({ type: e.via.type, node: e.via.node, ...(e.via.api ? { api: e.via.api } : {}), facts: e.facts });
        }
      }
      for (const k of fresh) {
        visited.add(k);
        if (!levels.has(k)) levels.set(k, level);
      }
      frontier = [...fresh];
    }
  }

  /** Caminhos mais curtos entre `key` e a raiz, no sentido da dependência (quem depende vem primeiro). */
  const paths = (key: string): DependencyHop[][] => {
    const out: DependencyHop[][] = [];
    for (const [dir, p] of preds) {
      const walk = (k: string): DependencyHop[][] => {
        if (k === root) return [[]];
        const acc: DependencyHop[][] = [];
        for (const [prev, hop] of p.get(k) ?? []) {
          for (const rest of walk(prev)) {
            acc.push(dir === "out" ? [...rest, hop] : [hop, ...rest]);
            if (acc.length >= MAX_PATHS) return acc;
          }
        }
        return acc;
      };
      out.push(...walk(key));
    }
    return out.slice(0, MAX_PATHS);
  };

  return { levels, edges, paths };
}

/** Um nível de dependências para vários componentes, numa direção, com as afirmações paralelas juntas. */
export async function dependencyStep(r: GraphReader, keys: string[], dir: Dir, vis: Vis): Promise<DependencyEdge[]> {
  const byId = new Map<string, DependencyEdge>();
  for (const row of await r.dependencyRows(keys, dir, vis)) {
    const via = toNodeRef(row.via);
    const id = JSON.stringify([row.from, row.to, row.kind, via.key]);
    let e = byId.get(id);
    if (!e) {
      const ep = row.endpoint;
      const endpoint = ep && (ep.method || ep.path) ? { ...(ep.method ? { method: ep.method } : {}), ...(ep.path ? { path: ep.path } : {}) } : undefined;
      e = {
        from: row.from,
        to: row.to,
        via: { type: row.kind, node: via, ...(row.api ? { api: toNodeRef(row.api) } : {}), ...(endpoint ? { endpoint } : {}) },
        facts: { dependent: [], provider: [] },
      };
      byId.set(id, e);
    }
    mergeFacts(e.facts.dependent, [relFact(row.dependent.type, row.dependent.rel)]);
    mergeFacts(e.facts.provider, [relFact(row.provider.type, row.provider.rel)]);
  }
  return [...byId.values()];
}
