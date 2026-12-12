import { ApiError } from "../../errors";
import type { NodeType, RelationType } from "../../model/model";
import { groupEdges, toFact, toNodeRef, type Edge, type Fact, type NodeRef, type RelRow } from "../facts";
import type { Dir, GraphReader, SourceRow } from "../reader";
import { visible, type Vis, type ViewOpt } from "../view";

/**
 * Todas as consultas aceitam as afirmações `stale` sob pedido e o recorte de um ambiente (`environment`): sem ele,
 * o retrato da linha principal; com ele, o das versões implantadas ali. Ver `view.ts`.
 */
export type StaleOpt = ViewOpt;

/**
 * Nó com as próprias afirmações de existência. `status`: `current` enquanto alguma fonte afirma o nó ou uma
 * relação current chega nele; `stale` quando todas deixaram de afirmar. `referenced`: alguma relação apontou
 * para ele, nenhuma fonte o declarou (ele existe só como ponta).
 */
export type NodeView = {
  key: string;
  type: string;
  status: string;
  props: Record<string, unknown>;
  referenced: boolean;
  aliases: string[];
  facts: Fact[];
};

/** Um passo de um caminho: a relação seguida, o nó a que ela chega e as afirmações dela. */
export type Hop = Edge;

/** Um dataset visto de um componente: se ele é dono da estrutura, se lê e se escreve, cada um com as afirmações. */
export type DataUse = {
  dataset: NodeRef;
  owns?: Fact[];
  reads?: Fact[];
  writes?: Fact[];
};

export const MAX_DEPTH = 5;
export const MAX_LIST = 500;

const NODE_META = new Set(["key", "type", "createdAt", "status"]);

/** O recorte de um ambiente, quando a consulta tem, para abrir a resposta. */
export const environmentOf = (s: Vis) => (s.environment ? { environment: s.environment } : {});

export const parseScope = (scopeKey: unknown): Record<string, string> =>
  scopeKey ? (JSON.parse(scopeKey as string) as Record<string, string>) : {};

export async function nodeView(r: GraphReader, key: string, vis: Vis): Promise<NodeView> {
  const [v] = await nodeViews(r, [key], vis);
  if (!v) throw new ApiError(404, `Nó "${key}" não encontrado`);
  return v;
}

/**
 * Nós com as afirmações de existência (todas as do retrato da consulta, com o status) e os apelidos. No recorte de um
 * ambiente, as propriedades de um retrato congelado visível (ex.: o contrato de um endpoint naquela versão) valem
 * por cima das do nó, que são as da linha principal.
 */
export async function nodeViews(r: GraphReader, keys: string[], vis: Vis): Promise<NodeView[]> {
  if (keys.length === 0) return [];
  return (await r.nodes(keys)).map((row) => {
    const rawClaims = row.claims.filter((c) => visible(c, vis));
    const frozenProps = rawClaims.filter((c) => c.revision != null && c.props).map((c) => JSON.parse(c.props as string));
    const props = Object.assign({}, row.props, ...frozenProps) as Record<string, unknown>;
    const claims = rawClaims.map((c) => toFact(c));
    claims.sort((a, b) => a.source.localeCompare(b.source));
    return {
      key: props.key as string,
      type: props.type as string,
      status: (props.status as string | undefined) ?? "current",
      props: Object.fromEntries(Object.entries(props).filter(([k]) => !NODE_META.has(k))),
      referenced: claims.length === 0,
      aliases: [...row.aliases].sort(),
      facts: claims,
    };
  });
}

export async function nodeRefs(r: GraphReader, keys: string[]): Promise<Map<string, NodeRef>> {
  return new Map((await r.nodeRefs(keys)).map((n) => [n.key as string, toNodeRef(n)]));
}

export async function edges(r: GraphReader, key: string, type: RelationType, dir: Dir, s: Vis): Promise<Edge[]> {
  return (await edgesOf(r, [key], type, dir, s)).get(key) ?? [];
}

/** Relações de um tipo, numa direção, para vários nós de uma vez, com as afirmações paralelas agrupadas. */
export async function edgesOf(r: GraphReader, keys: string[], type: RelationType, dir: Dir, vis: Vis): Promise<Map<string, Edge[]>> {
  if (keys.length === 0) return new Map();
  const rows = new Map<string, RelRow[]>();
  for (const { owner, node, rel } of await r.relations(keys, type, dir, vis)) {
    rows.set(owner, [...(rows.get(owner) ?? []), { type, node, rel }]);
  }
  return new Map([...rows].map(([k, rs]) => [k, groupEdges(rs, dir)]));
}

/** Datasets de cada componente, juntando OWNS_DATA, READS e WRITES por dataset. */
export async function dataUseOf(r: GraphReader, keys: string[], s: Vis): Promise<Map<string, DataUse[]>> {
  const [owns, reads, writes] = await Promise.all([
    edgesOf(r, keys, "OWNS_DATA", "out", s),
    edgesOf(r, keys, "READS", "out", s),
    edgesOf(r, keys, "WRITES", "out", s),
  ]);
  const out = new Map<string, DataUse[]>();
  for (const k of keys) {
    const byDataset = new Map<string, DataUse>();
    const add = (es: Edge[] | undefined, field: "owns" | "reads" | "writes") => {
      for (const e of es ?? []) {
        const use = byDataset.get(e.node.key) ?? { dataset: e.node };
        use[field] = e.facts;
        byDataset.set(e.node.key, use);
      }
    };
    add(owns.get(k), "owns");
    add(reads.get(k), "reads");
    add(writes.get(k), "writes");
    if (byDataset.size > 0) out.set(k, [...byDataset.values()].sort((a, b) => a.dataset.key.localeCompare(b.dataset.key)));
  }
  return out;
}

export type SourceCoverage = { source: string; scopes: number; lastObservedAt: string };

/** O que uma resposta vazia quer dizer: quais fontes afirmam hoje aquele tipo de fato. */
export type Coverage = { what: string; sources: SourceCoverage[]; note?: string };

/** Tipos de fato que respondem perguntas comuns e ficam vazios sem uma fonte específica. */
export const COVERAGE = {
  owners: { what: "donos de componentes (OWNED_BY)", relations: ["OWNED_BY"] },
  org: { what: "estrutura organizacional (Group, MEMBER_OF)", nodes: ["Group"], relations: ["MEMBER_OF"] },
  systems: { what: "sistemas e domínios (PART_OF)", relations: ["PART_OF"] },
  resources: { what: "bancos, brokers e caches usados (USES_TECHNOLOGY, e USES_RESOURCE em cada ambiente)", relations: ["USES_TECHNOLOGY", "USES_RESOURCE"] },
  routes: { what: "rotas de gateway e ingress (ROUTES)", relations: ["ROUTES"] },
  data: { what: "datasets e acessos a eles (OWNS_DATA, READS, WRITES)", relations: ["OWNS_DATA", "READS", "WRITES"] },
  environments: { what: "ambientes da infraestrutura (IN_ENVIRONMENT)", relations: ["IN_ENVIRONMENT"] },
  deployments: { what: "implantações dos componentes nos ambientes (DEPLOYED_IN)", relations: ["DEPLOYED_IN"] },
  libraries: { what: "bibliotecas dos componentes (DEPENDS_ON)", relations: ["DEPENDS_ON"] },
  types: { what: "tipos de componente da organização (ComponentType)", nodes: ["ComponentType"], relations: ["OF_TYPE"] },
  channels: { what: "componentes dos canais (COMPOSES)", relations: ["COMPOSES"] },
} satisfies Record<string, { what: string; nodes?: NodeType[]; relations: RelationType[] }>;

export async function coverage(r: GraphReader, which: keyof typeof COVERAGE): Promise<Coverage> {
  const spec: { what: string; nodes?: NodeType[]; relations: RelationType[] } = COVERAGE[which];
  const bySource = new Map<string, { scopes: Set<string>; last: string }>();
  const add = (rows: SourceRow[]) => {
    for (const row of rows) {
      const e = bySource.get(row.source) ?? { scopes: new Set<string>(), last: "" };
      row.scopes.forEach((x) => e.scopes.add(x));
      if (row.last > e.last) e.last = row.last;
      bySource.set(row.source, e);
    }
  };
  if (spec.nodes) add(await r.claimSources(spec.nodes));
  for (const t of spec.relations) add(await r.relationSources(t));
  const sources = [...bySource]
    .map(([source, e]) => ({ source, scopes: e.scopes.size, lastObservedAt: e.last }))
    .sort((a, b) => a.source.localeCompare(b.source));
  return {
    what: spec.what,
    sources,
    ...(sources.length === 0
      ? { note: `Nenhuma fonte publicou ${spec.what}. Vazio aqui quer dizer sem dados, não que não existe.` }
      : {}),
  };
}

/** O que ninguém cobre ainda, em frases prontas para avisar o usuário. */
export async function coverageGaps(r: GraphReader): Promise<string[]> {
  const all = await Promise.all((Object.keys(COVERAGE) as (keyof typeof COVERAGE)[]).map((k) => coverage(r, k)));
  return all.filter((c) => c.sources.length === 0).map((c) => c.note!);
}
