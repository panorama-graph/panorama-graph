import type { Edge, NodeRef } from "../facts";
import type { GraphReader } from "../reader";
import { resolveRef } from "../resolveRef";
import { resolveView, stampVersions, type Vis } from "../view";
import { dependencyStep } from "./dependencies";
import { coverage, edges, edgesOf, environmentOf, MAX_DEPTH, MAX_LIST, nodeRefs, nodeView, nodeViews, type StaleOpt } from "./shared";

/** O papel no canal segundo as afirmações: base, se alguma fonte diz base; module, se alguma diz module. */
export function roleOf(e: Edge): "base" | "module" | undefined {
  const roles = new Set(e.facts.map((f) => f.props?.role));
  return roles.has("base") ? "base" : roles.has("module") ? "module" : undefined;
}

/** Um tipo de componente com os tipos acima dele, do pai até o topo, e o alcance que vale para ele. */
export type TypeChain = { path: NodeRef[]; reach?: string };

/**
 * Para cada tipo de componente, os tipos de que ele faz parte (PART_OF, um pai por tipo, até MAX_DEPTH níveis) e o
 * alcance: o declarado no próprio tipo ou no ancestral mais próximo que o declara.
 */
export async function typeChains(r: GraphReader, keys: string[], s: Vis): Promise<Map<string, TypeChain>> {
  const parent = new Map<string, NodeRef>();
  let frontier = [...new Set(keys)];
  for (let depth = 0; depth < MAX_DEPTH && frontier.length > 0; depth++) {
    const ups = await edgesOf(r, frontier, "PART_OF", "out", s);
    frontier = [];
    for (const [k, es] of ups) {
      const p = es.find((e) => e.node.type === "ComponentType");
      if (!p || parent.has(k) || p.node.key === k) continue;
      parent.set(k, p.node);
      frontier.push(p.node.key);
    }
  }
  const all = [...new Set([...keys, ...[...parent.values()].map((n) => n.key)])];
  const reachOf = new Map((await nodeViews(r, all, s)).map((v) => [v.key, v.props.reach as string | undefined]));
  return new Map(
    keys.map((k) => {
      const path: NodeRef[] = [];
      const seen = new Set([k]);
      let reach = reachOf.get(k);
      for (let p = parent.get(k); p && !seen.has(p.key); p = parent.get(p.key)) {
        seen.add(p.key);
        path.push(p);
        reach ??= reachOf.get(p.key);
      }
      return [k, { path, ...(reach ? { reach } : {}) }];
    }),
  );
}

/** As arestas OF_TYPE de um componente, cada uma com os tipos acima e o alcance que vale. */
export async function withChains(r: GraphReader, types: Edge[], s: Vis) {
  const chains = await typeChains(r, types.map((e) => e.node.key), s);
  return types.map((e) => ({ ...e, ...chains.get(e.node.key)! }));
}

/**
 * Os tipos de componente que a organização carregou, em árvore (cada um depois do pai), com o alcance declarado e o
 * que vale (herdado), e quantos componentes apontam para cada um.
 */
export async function componentTypes(r: GraphReader, opts: StaleOpt = {}) {
  const s = await resolveView(r, opts);
  const found = await r.findNodes({ text: "", types: ["ComponentType"], referencedOnly: false }, s, MAX_LIST);
  const keys = found.map((f) => f.node.key as string);
  const [views, chains, members] = await Promise.all([
    nodeViews(r, keys, s),
    typeChains(r, keys, s),
    r.relations(keys, "OF_TYPE", "in", s),
  ]);
  const count = new Map<string, Set<string>>();
  for (const m of members) count.set(m.owner, (count.get(m.owner) ?? new Set()).add(m.node.key as string));
  const byKey = new Map(views.map((v) => [v.key, v]));
  const parentOf = (k: string) => {
    const p = chains.get(k)?.path[0]?.key;
    return p && byKey.has(p) ? p : undefined;
  };
  const children = new Map<string | undefined, string[]>();
  for (const k of keys) children.set(parentOf(k), [...(children.get(parentOf(k)) ?? []), k]);
  const name = (k: string) => ((byKey.get(k)?.props.name as string | undefined) ?? k).toLowerCase();
  const out: Record<string, unknown>[] = [];
  const walk = (p: string | undefined, depth: number, seen: Set<string>) => {
    for (const k of (children.get(p) ?? []).sort((a, b) => name(a).localeCompare(name(b)))) {
      if (seen.has(k)) continue;
      seen.add(k);
      const v = byKey.get(k)!;
      const own = v.props.reach as string | undefined;
      const reach = chains.get(k)?.reach;
      out.push({
        key: k,
        ...(v.props.name ? { name: v.props.name } : {}),
        ...(v.props.description ? { description: v.props.description } : {}),
        ...(parentOf(k) ? { parent: parentOf(k) } : {}),
        depth,
        ...(own ? { declaredReach: own } : {}),
        ...(reach ? { reach } : {}),
        components: count.get(k)?.size ?? 0,
      });
      walk(k, depth + 1, seen);
    }
  };
  walk(undefined, 0, new Set());
  return { types: out, ...(out.length === 0 ? { coverage: { types: await coverage(r, "types") } } : {}) };
}

/**
 * Um canal: o tipo, o dono, os componentes que o compõem (a base e os módulos, cada um com o dono) e os componentes
 * por trás, de que os do canal dependem direto (por API, endpoint ou evento), com as dependências.
 */
export async function channelGet(r: GraphReader, ref: string, opts: StaleOpt = {}) {
  const s = await resolveView(r, opts);
  const { key } = await resolveRef(r, ref, ["Channel"]);
  const [channel, types, owners, composed] = await Promise.all([
    nodeView(r, key, s),
    edges(r, key, "OF_TYPE", "out", s),
    edges(r, key, "OWNED_BY", "out", s),
    edges(r, key, "COMPOSES", "in", s),
  ]);
  const inChannel = composed.map((e) => e.node.key);
  const [componentOwners, deps] = await Promise.all([
    edgesOf(r, inChannel, "OWNED_BY", "out", s),
    dependencyStep(r, inChannel, "out", s),
  ]);
  const dependencies = deps.filter((d) => !inChannel.includes(d.to));
  const behindKeys = [...new Set(dependencies.map((d) => d.to))].sort();
  const [refs, behindOwners] = await Promise.all([nodeRefs(r, behindKeys), edgesOf(r, behindKeys, "OWNED_BY", "out", s)]);
  const rank = (e: Edge) => (roleOf(e) === "base" ? 0 : roleOf(e) === "module" ? 1 : 2);
  const components = composed
    .map((e) => ({ ...e, ...(roleOf(e) ? { role: roleOf(e) } : {}), owners: componentOwners.get(e.node.key) ?? [] }))
    .sort((a, b) => rank(a) - rank(b) || a.node.key.localeCompare(b.node.key));
  return stampVersions(
    {
      ...environmentOf(s),
      channel,
      types,
      owners,
      components,
      behind: behindKeys.map((k) => ({
        ...refs.get(k)!,
        owners: behindOwners.get(k) ?? [],
        usedBy: [...new Set(dependencies.filter((d) => d.to === k).map((d) => d.from))].sort(),
      })),
      dependencies,
      ...(components.length === 0 ? { coverage: { components: await coverage(r, "channels") } } : {}),
    },
    s,
  );
}
