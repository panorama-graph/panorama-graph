import { ApiError } from "../../errors";
import { groupEdges, type Edge, type Fact, type RelRow } from "../facts";
import { libraryUse } from "../libraries";
import type { Dir, GraphReader } from "../reader";
import { resolveRef } from "../resolveRef";
import { deployedVersion, resolveView, type Vis } from "../view";
import { componentsList } from "./components";
import { dependencyStep, traverse, type DependencyEdge } from "./dependencies";
import { coverageGaps, dataUseOf, edgesOf, MAX_DEPTH, MAX_LIST, nodeViews, type StaleOpt } from "./shared";

/**
 * Retrato da arquitetura numa chamada: componentes (dono, stack, APIs com a contagem de endpoints e os
 * contratos, a infraestrutura que o código usa (pela tecnologia), recursos com o tipo e a instância em que estão, contagem de bibliotecas), dependências lógicas entre eles, tópicos com quem publica e
 * quem assina, e a cobertura (que fontes já publicaram e o que ainda ninguém cobre). Bibliotecas só entram
 * como contagem: o detalhe está em library_usage. A exceção são as que um componente do grafo gera (um framework
 * ou biblioteca interna com repositório): `libraryLinks` liga quem usa ao componente, com o pacote e a versão. Com `domain` ou `team`, só os componentes do recorte e as
 * dependências que entram ou saem dele. Com `component`, a vizinhança dele até `depth` níveis nas duas
 * direções, com o nível de cada componente e as dependências entre todos os do recorte. Cada recurso e
 * instância traz o ambiente em que está (IN_ENVIRONMENT); com `environment`, só ficam os recursos e as
 * instâncias de tópico daquele ambiente (o do recurso ou o da instância em que ele está).
 */
export async function architectureOverview(
  r: GraphReader,
  filters: { domain?: string; team?: string; component?: string; depth?: number; environment?: string } & StaleOpt = {},
) {
  if (filters.component && (filters.domain || filters.team)) {
    throw new ApiError(422, "Use component sozinho, ou domain e team: são recortes diferentes");
  }
  const depth = Math.min(Math.max(filters.depth ?? 1, 1), MAX_DEPTH);
  const scoped = filters.domain || filters.team ? await componentsList(r, filters) : null;
  const s = await resolveView(r, filters);
  const environment = s.environment;
  let keys: string[];
  let truncated = false;
  let levels: Map<string, number> | null = null;
  let center: string | null = null;
  if (filters.component) {
    center = (await resolveRef(r, filters.component, ["Component"])).key;
    levels = (await traverse(r, center, ["out", "in"], depth, s)).levels;
    keys = [...levels.keys()];
  } else if (scoped) {
    keys = scoped.components.map((c) => c.key);
    truncated = scoped.truncated;
  } else {
    const found = await r.componentKeys(s, MAX_LIST + 1);
    keys = found.slice(0, MAX_LIST);
    truncated = found.length > MAX_LIST;
  }

  const [views, owners, systems, stack, provides, infrastructure, resources, libraries, publishes, subscribes, data] = await Promise.all([
    nodeViews(r, keys, s),
    edgesOf(r, keys, "OWNED_BY", "out", s),
    edgesOf(r, keys, "PART_OF", "out", s),
    edgesOf(r, keys, "BUILT_WITH", "out", s),
    edgesOf(r, keys, "PROVIDES", "out", s),
    edgesOf(r, keys, "USES_TECHNOLOGY", "out", s),
    edgesOf(r, keys, "USES_RESOURCE", "out", s),
    r.countRelations(keys, "DEPENDS_ON", s),
    edgesOf(r, keys, "PUBLISHES", "out", s),
    edgesOf(r, keys, "SUBSCRIBES", "out", s),
    dataUseOf(r, keys, s),
  ]);
  const apiKeys = [...new Set([...provides.values()].flat().map((e) => e.node.key))];
  const topicKeys = [...new Set([...publishes.values(), ...subscribes.values()].flat().map((e) => e.node.key))];
  const resourceKeys = [...new Set([...resources.values()].flat().map((e) => e.node.key))];
  const systemKeys = [...new Set([...systems.values()].flat().filter((e) => e.node.type === "System").map((e) => e.node.key))];
  const [endpoints, apiContracts, publishers, subscribers, topicContracts, resourceHosts, topicHosts, systemDomains] = await Promise.all([
    r.countRelations(apiKeys, "HAS_ENDPOINT", s),
    edgesOf(r, apiKeys, "SPECIFIED_BY", "out", s),
    edgesOf(r, topicKeys, "PUBLISHES", "in", s),
    edgesOf(r, topicKeys, "SUBSCRIBES", "in", s),
    edgesOf(r, topicKeys, "SPECIFIED_BY", "out", s),
    edgesOf(r, resourceKeys, "HOSTED_ON", "out", s),
    edgesOf(r, topicKeys, "HOSTED_ON", "out", s),
    edgesOf(r, systemKeys, "PART_OF", "out", s),
  ]);

  // Instância → componente de infraestrutura (INSTANCE_OF): do recurso usado, da instância em que ele está e do broker do tópico.
  const hostKeys = [...resourceHosts.values(), ...topicHosts.values()].flat().map((e) => e.node.key);
  const instanceKeys = [...new Set([...resourceKeys, ...hostKeys])];
  const [instanceOf, environments] = await Promise.all([
    edgesOf(r, instanceKeys, "INSTANCE_OF", "out", s),
    edgesOf(r, instanceKeys, "IN_ENVIRONMENT", "out", s),
  ]);
  const infraOf = (key: string) => {
    const [e] = instanceOf.get(key) ?? [];
    return e ? { instanceOf: { key: e.node.key, ...(e.node.name ? { name: e.node.name } : {}), facts: e.facts } } : {};
  };
  const envsOf = (key: string) =>
    (environments.get(key) ?? []).map((e) => ({
      key: e.node.key,
      ...(e.node.name ? { name: e.node.name } : {}),
      ...(e.node.kind ? { kind: e.node.kind } : {}),
      facts: e.facts,
    }));
  const inEnvironment = (key: string) => !environment || (environments.get(key) ?? []).some((e) => e.node.key === environment);
  const hosts = (es: Edge[] | undefined) =>
    (es ?? []).map((h) => ({
      key: h.node.key,
      ...(h.node.name ? { name: h.node.name } : {}),
      ...infraOf(h.node.key),
      environments: envsOf(h.node.key),
      facts: h.facts,
    }));

  // Dependências que saem do recorte; num recorte por domínio ou time, também as que entram nele;
  // na vizinhança de um componente, só as entre componentes da vizinhança.
  let steps = [...(await dependencyStep(r, keys, "out", s)), ...(scoped ? await dependencyStep(r, keys, "in", s) : [])];
  if (levels) steps = steps.filter((e) => levels.has(e.to));
  const deps = new Map<string, { from: string; to: string; via: { type: string; node: string; api?: string; endpoint?: { method?: string; path?: string }; facts: DependencyEdge["facts"] }[] }>();
  const seenVia = new Set<string>();
  for (const e of steps) {
    const viaId = JSON.stringify([e.from, e.to, e.via.type, e.via.node.key]);
    if (seenVia.has(viaId)) continue;
    seenVia.add(viaId);
    const id = JSON.stringify([e.from, e.to]);
    if (!deps.has(id)) deps.set(id, { from: e.from, to: e.to, via: [] });
    deps.get(id)!.via.push({
      type: e.via.type,
      node: e.via.node.key,
      ...(e.via.api ? { api: e.via.api.key } : {}),
      ...(e.via.endpoint ? { endpoint: e.via.endpoint } : {}),
      facts: e.facts,
    });
  }

  // Num recorte, quem está do outro lado de uma dependência: o nome, o tipo e o domínio (pelo sistema), para o desenho
  // agrupá-lo como fora do recorte.
  const listed = new Set(keys);
  const outsideKeys = scoped ? [...new Set([...deps.values()].flatMap((d) => [d.from, d.to]).filter((k) => !listed.has(k)))].sort() : [];
  const [outsideViews, outsideSystems] = await Promise.all([nodeViews(r, outsideKeys, s), edgesOf(r, outsideKeys, "PART_OF", "out", s)]);
  const outsideSystemKeys = [...new Set([...outsideSystems.values()].flat().filter((e) => e.node.type === "System").map((e) => e.node.key))];
  const outsideDomains = await edgesOf(r, outsideSystemKeys, "PART_OF", "out", s);
  const outside = outsideViews.map((v) => {
    const domains = new Map<string, string | undefined>();
    for (const sys of (outsideSystems.get(v.key) ?? []).filter((e) => e.node.type === "System")) {
      for (const d of (outsideDomains.get(sys.node.key) ?? []).filter((e) => e.node.type === "Domain")) domains.set(d.node.key, d.node.name);
    }
    return {
      key: v.key,
      ...(v.props.name ? { name: v.props.name as string } : {}),
      ...(v.props.kind ? { kind: v.props.kind as string } : {}),
      domains: [...domains].sort().map(([key, name]) => ({ key, ...(name ? { name } : {}) })),
    };
  });

  // Uso das bibliotecas que um componente do grafo gera: o que o recorte usa e, num recorte por domínio ou time
  // ou na vizinhança, também quem usa o que o recorte gera.
  const libraryLinks = new Map<string, LibraryLink>();
  for (const l of [...(await libraryLinksOf(r, keys, "out", s)), ...(scoped || center ? await libraryLinksOf(r, keys, "in", s) : [])]) {
    libraryLinks.set(JSON.stringify([l.from, l.to]), l);
  }

  const slim = (es: Edge[] | undefined) => (es ?? []).map((e) => ({ key: e.node.key, ...(e.identity ? { identity: e.identity } : {}), facts: e.facts }));
  const components = views
    .sort((a, b) => (levels ? levels.get(a.key)! - levels.get(b.key)! : 0) || a.key.localeCompare(b.key))
    .map((v) => ({
      key: v.key,
      name: v.props.name,
      kind: v.props.kind,
      ...(v.props.criticality ? { criticality: v.props.criticality } : {}),
      ...(deployedVersion(s, v.key) ? { version: deployedVersion(s, v.key) } : {}),
      ...(levels ? { level: levels.get(v.key) } : {}),
      ...(v.status !== "current" ? { status: v.status } : {}),
      owners: slim(owners.get(v.key)),
      systems: (systems.get(v.key) ?? [])
        .filter((e) => e.node.type === "System")
        .map((e) => ({
          key: e.node.key,
          ...(e.node.name ? { name: e.node.name } : {}),
          domains: (systemDomains.get(e.node.key) ?? [])
            .filter((d) => d.node.type === "Domain")
            .map((d) => ({ key: d.node.key, ...(d.node.name ? { name: d.node.name } : {}), facts: d.facts })),
          ...(e.identity ? { identity: e.identity } : {}),
          facts: e.facts,
        })),
      stack: slim(stack.get(v.key)),
      provides: (provides.get(v.key) ?? []).map((e) => ({
        key: e.node.key,
        ...(e.node.kind ? { kind: e.node.kind } : {}),
        endpoints: endpoints.get(e.node.key) ?? 0,
        contracts: (apiContracts.get(e.node.key) ?? []).map((c) => c.node.key),
        facts: e.facts,
      })),
      infrastructure: slim(infrastructure.get(v.key)),
      resources: (resources.get(v.key) ?? [])
        .filter((e) => inEnvironment(e.node.key) || (resourceHosts.get(e.node.key) ?? []).some((h) => inEnvironment(h.node.key)))
        .map((e) => ({
          key: e.node.key,
          ...(e.node.kind ? { kind: e.node.kind } : {}),
          ...(e.node.name ? { name: e.node.name } : {}),
          hostedOn: hosts(resourceHosts.get(e.node.key)),
          ...infraOf(e.node.key),
          environments: envsOf(e.node.key),
          ...(e.identity ? { identity: e.identity } : {}),
          facts: e.facts,
        })),
      data: data.get(v.key) ?? [],
      libraries: libraries.get(v.key) ?? 0,
    }));

  const topicRefs = new Map([...publishes.values(), ...subscribes.values()].flat().map((e) => [e.node.key, e.node]));
  const topics = topicKeys.sort().map((t) => ({
    key: t,
    ...(topicRefs.get(t)?.kind ? { kind: topicRefs.get(t)!.kind } : {}),
    ...(topicRefs.get(t)?.name ? { name: topicRefs.get(t)!.name } : {}),
    publishers: slim(publishers.get(t)),
    subscribers: slim(subscribers.get(t)),
    contracts: (topicContracts.get(t) ?? []).map((c) => c.node.key),
    hostedOn: hosts((topicHosts.get(t) ?? []).filter((h) => inEnvironment(h.node.key))),
  }));

  const [counts, sources, gaps] = await Promise.all([nodeCounts(r), r.loadedSourceRows(), coverageGaps(r)]);
  return {
    ...(scoped ? { filters: { domain: filters.domain, team: filters.team } } : {}),
    ...(center ? { center, depth } : {}),
    ...(environment ? { environment } : {}),
    ...(truncated ? { truncated } : {}),
    components,
    ...(scoped ? { outside } : {}),
    dependencies: [...deps.values()],
    libraryLinks: [...libraryLinks.values()],
    topics,
    nodes: counts,
    sources,
    ...(gaps.length > 0 ? { gaps } : {}),
    detail: "libraries é só a contagem: use component_libraries ou library_usage (libraryLinks traz só as bibliotecas que um componente do grafo gera); endpoints, api_consumers.",
  };
}

type LibraryLink = { from: string; to: string; packages: { key: string; version?: string; facts: Fact[] }[] };

/**
 * Componente que usa → componente que gera a biblioteca: as dependências diretas (DEPENDS_ON) de um pacote que um
 * componente do grafo gera (PRODUCES), com o pacote e a versão em uso. As bibliotecas de terceiros, que nenhum
 * componente gera, ficam de fora. `out`: o que os componentes de `keys` usam; `in`: quem usa o que eles geram.
 */
async function libraryLinksOf(r: GraphReader, keys: string[], dir: Dir, vis: Vis): Promise<LibraryLink[]> {
  const rows = new Map<string, RelRow[]>();
  for (const { user, producer, node, rel } of await r.libraryLinkRows(keys, dir, vis)) {
    const id = JSON.stringify([user, producer, node.key]);
    rows.set(id, [...(rows.get(id) ?? []), { type: "DEPENDS_ON", node, rel }]);
  }
  const links = new Map<string, LibraryLink>();
  for (const [id, rs] of rows) {
    const use = libraryUse(groupEdges(rs, "out")[0]);
    if (!use.direct) continue;
    const [from, to] = JSON.parse(id) as [string, string];
    const link = links.get(JSON.stringify([from, to])) ?? { from, to, packages: [] };
    link.packages.push({ key: use.node.key, ...(use.version ? { version: use.version } : {}), facts: use.facts });
    links.set(JSON.stringify([from, to]), link);
  }
  return [...links.values()];
}

/** Nós por tipo: os current e, à parte, quantos stale ficaram ocultos. */
async function nodeCounts(r: GraphReader) {
  const current: Record<string, number> = {};
  const stale: Record<string, number> = {};
  for (const { type, status, n } of await r.nodeCountRows()) {
    (status === "current" ? current : stale)[type] = n;
  }
  return {
    current,
    ...(Object.keys(stale).length > 0 ? { staleHidden: stale, note: "nós que nenhuma fonte afirma mais; includeStale mostra" } : {}),
  };
}
