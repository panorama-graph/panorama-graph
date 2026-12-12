import { groupEdges, mergeFacts, type Edge, type Fact, type NodeRef } from "../facts";
import type { GraphReader } from "../reader";
import { resolveRef } from "../resolveRef";
import { resolveView, stampVersions, type Vis } from "../view";
import { roleOf, withChains } from "./channels";
import {
  coverage,
  dataUseOf,
  edges,
  edgesOf,
  environmentOf,
  MAX_DEPTH,
  MAX_LIST,
  nodeView,
  nodeViews,
  type Hop,
  type StaleOpt,
} from "./shared";

/**
 * Componente com dono, sistema e domínio, repositório, stack, APIs oferecidas, pacotes gerados, gateways, a infraestrutura
 * que o código usa (pela tecnologia) e os recursos de cada ambiente até o motor.
 */
export async function componentGet(r: GraphReader, ref: string, opts: StaleOpt = {}) {
  const s = await resolveView(r, opts);
  const { key } = await resolveRef(r, ref, ["Component"]);
  const [node, owners, systems, repositories, stack, provides, packages, reachesVia, infrastructure, resources, data, deployed, revision, libraries, types, channels] = await Promise.all([
    nodeView(r, key, s),
    edges(r, key, "OWNED_BY", "out", s),
    edges(r, key, "PART_OF", "out", s),
    edges(r, key, "HOSTED_IN", "out", s),
    edges(r, key, "BUILT_WITH", "out", s),
    edges(r, key, "PROVIDES", "out", s),
    edges(r, key, "PRODUCES", "out", s),
    edges(r, key, "REACHES_VIA", "out", s),
    edges(r, key, "USES_TECHNOLOGY", "out", s),
    edges(r, key, "USES_RESOURCE", "out", s),
    dataUseOf(r, [key], s),
    edges(r, key, "DEPLOYED_IN", "out", s),
    lineRevision(r, key),
    r.countRelations([key], "DEPENDS_ON", s),
    edges(r, key, "OF_TYPE", "out", s),
    edges(r, key, "COMPOSES", "out", s),
  ]);
  const domains = await edgesOf(r, systems.map((e) => e.node.key), "PART_OF", "out", s);
  const hosts = await edgesOf(r, resources.map((e) => e.node.key), "HOSTED_ON", "out", s);
  const instances = [...resources.map((e) => e.node.key), ...[...hosts.values()].flat().map((e) => e.node.key)];
  const [runs, environments] = await Promise.all([
    edgesOf(r, instances, "RUNS", "out", s),
    edgesOf(r, instances, "IN_ENVIRONMENT", "out", s),
  ]);
  const endpoints = await edgesOf(r, provides.map((e) => e.node.key), "HAS_ENDPOINT", "out", s);

  return stampVersions({
    ...environmentOf(s),
    component: node,
    ...(revision ? { revision } : {}),
    deployments: await deploymentsOf(r, key, deployed, revision),
    owners,
    systems: systems.map((e) => ({ ...e, domains: domains.get(e.node.key) ?? [] })),
    types: await withChains(r, types, s),
    channels: channels.map((e) => ({ ...e, ...(roleOf(e) ? { role: roleOf(e) } : {}) })),
    repositories,
    stack,
    provides: provides.map((e) => ({ ...e, endpoints: endpoints.get(e.node.key) ?? [] })),
    packages,
    reachesVia,
    infrastructure,
    resources: resources.map((e) => ({
      ...e,
      environments: environments.get(e.node.key) ?? [],
      runs: runs.get(e.node.key) ?? [],
      hostedOn: (hosts.get(e.node.key) ?? []).map((h) => ({
        ...h,
        environments: environments.get(h.node.key) ?? [],
        runs: runs.get(h.node.key) ?? [],
      })),
    })),
    data: data.get(key) ?? [],
    libraries: { count: libraries.get(key) ?? 0, detail: "use component_libraries para as bibliotecas e versões do componente" },
    ...(owners.length === 0 || (resources.length === 0 && infrastructure.length === 0) || !data.has(key) || deployed.length === 0
      ? {
          coverage: {
            ...(owners.length === 0 ? { owners: await coverage(r, "owners") } : {}),
            ...(resources.length === 0 && infrastructure.length === 0 ? { resources: await coverage(r, "resources") } : {}),
            ...(!data.has(key) ? { data: await coverage(r, "data") } : {}),
            ...(deployed.length === 0 ? { deployments: await coverage(r, "deployments") } : {}),
          },
        }
      : {}),
  }, s);
}

/**
 * Componentes filtrados, cada um com o dono. Cada filtro devolve o caminho que o satisfez, com as afirmações:
 * domínio por System→Domain, time por OWNED_BY (inclui subgrupos), tecnologia por BUILT_WITH, pelo motor que o código
 * usa (USES_TECHNOLOGY) ou pelo recurso usado num ambiente (USES_RESOURCE → HOSTED_ON → RUNS), tipo por OF_TYPE (inclui os tipos abaixo), canal por COMPOSES.
 */
export async function componentsList(
  r: GraphReader,
  filters: { domain?: string; team?: string; kind?: string; technology?: string; type?: string; channel?: string } & StaleOpt,
) {
  const s = await resolveView(r, filters);
  const matches: Map<string, { filter: string; path: Hop[] }[]>[] = [];

  const by = [
    ["domain", filters.domain, "Domain"],
    ["team", filters.team, "Group"],
    ["technology", filters.technology, "Technology"],
    ["type", filters.type, "ComponentType"],
    ["channel", filters.channel, "Channel"],
  ] as const;
  for (const [filter, ref, type] of by) {
    if (!ref) continue;
    const { key } = await resolveRef(r, ref, [type]);
    matches.push(await paths(r, filter, key, s));
  }

  const keys =
    matches.length > 0
      ? [...matches[0].keys()].filter((k) => matches.every((m) => m.has(k)))
      : await r.componentKeys(s, MAX_LIST + 1);

  const [views, owners, types] = await Promise.all([
    nodeViews(r, keys, s),
    edgesOf(r, keys, "OWNED_BY", "out", s),
    edgesOf(r, keys, "OF_TYPE", "out", s),
  ]);
  const components = views
    .filter((v) => !filters.kind || v.props.kind === filters.kind)
    .map((v) => ({
      ...v,
      owners: owners.get(v.key) ?? [],
      types: types.get(v.key) ?? [],
      matchedBy: matches.flatMap((m) => m.get(v.key) ?? []),
    }))
    .sort((a, b) => a.key.localeCompare(b.key));
  const noOwner = components.some((c) => c.owners.length === 0);
  return {
    count: Math.min(components.length, MAX_LIST),
    truncated: components.length > MAX_LIST,
    components: components.slice(0, MAX_LIST),
    ...(noOwner ? { coverage: { owners: await coverage(r, "owners") } } : {}),
  };
}

/** Os caminhos de um filtro, por componente, juntando as afirmações paralelas de cada passo. */
async function paths(
  r: GraphReader,
  filter: "domain" | "team" | "technology" | "type" | "channel",
  target: string,
  s: Vis,
): Promise<Map<string, { filter: string; path: Hop[] }[]>> {
  const byComponent = new Map<string, Map<string, Hop[]>>();
  for (const { component, hops } of await r.componentPaths(filter, target, s, MAX_DEPTH)) {
    const sig = JSON.stringify(hops.map((h) => [h.type, h.node.key]));
    const perPath = byComponent.get(component) ?? new Map<string, Hop[]>();
    byComponent.set(component, perPath);
    const known = perPath.get(sig);
    const fresh = hops.map((h) => groupEdges([h])[0]);
    if (!known) perPath.set(sig, fresh);
    else known.forEach((hop, i) => mergeFacts(hop.facts, fresh[i].facts));
  }
  return new Map([...byComponent].map(([c, ps]) => [c, [...ps.values()].map((path) => ({ filter, path }))]));
}

/**
 * De que commit e versão é o retrato da linha principal de um componente: o commit do retrato mais recente entre as
 * fontes, e a versão que alguma fonte informou para esse commit (nem todo artefato traz a versão).
 */
export type LineRevision = { commit: string; version?: string; observedAt: string };

export async function lineRevision(r: GraphReader, component: string): Promise<LineRevision | null> {
  const rows = await r.lineRevisions(component);
  const [latest] = rows;
  if (!latest) return null;
  const version = rows.find((x) => x.commit === latest.commit && x.version)?.version;
  return { commit: latest.commit, ...(version ? { version } : {}), observedAt: latest.observedAt };
}

/** Uma implantação do componente: em que ambiente, que versão e commit, desde quando e se há retrato daquela versão. */
export type Deployment = {
  environment: NodeRef;
  version: string;
  commit: string;
  image?: string;
  replicas?: string;
  status: string;
  since: string;
  lastSeen: string;
  frozen: boolean;
  sameAsDefault: boolean | null;
  facts: Fact[];
};

/**
 * As implantações (DEPLOYED_IN) vistas a partir do componente, uma por ambiente e commit. `frozen`: o grafo tem o
 * retrato daquele commit (o recorte do ambiente mostra a versão implantada); `sameAsDefault`: o commit é o da linha
 * principal (null quando a linha principal não diz de que commit é).
 */
async function deploymentsOf(r: GraphReader, component: string, deployed: Edge[], line: LineRevision | null): Promise<Deployment[]> {
  if (deployed.length === 0) return [];
  const commits = [...new Set(deployed.map((e) => e.identity?.commit as string))];
  const frozen = new Set(await r.frozenCommits(component, commits));
  return deployed
    .map((e): Deployment => {
      const commit = e.identity?.commit as string;
      const props = Object.assign({}, ...e.facts.map((f) => f.props ?? {})) as Record<string, string>;
      const current = e.facts.some((f) => f.status === "current" && !f.rejected);
      return {
        environment: e.node,
        version: props.version,
        commit,
        ...(props.image ? { image: props.image } : {}),
        ...(props.replicas ? { replicas: props.replicas } : {}),
        status: current ? "current" : "stale",
        since: e.facts.map((f) => f.firstObservedAt).sort()[0],
        lastSeen: e.facts.map((f) => f.observedAt).sort().at(-1)!,
        frozen: frozen.has(commit),
        sameAsDefault: line ? line.commit === commit : null,
        facts: e.facts,
      };
    })
    .sort((a, b) => environmentRank(a.environment) - environmentRank(b.environment) || b.since.localeCompare(a.since));
}

const ENV_ORDER = ["development", "test", "staging", "production"];
const environmentRank = (env: NodeRef) => {
  const i = ENV_ORDER.indexOf(env.kind ?? "");
  return i < 0 ? ENV_ORDER.length : i;
};
