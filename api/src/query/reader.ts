import type { NodeType, RelationType, SnapshotState } from "../model/model";
import type { RelRow } from "./facts";
import type { Vis } from "./view";

/**
 * O que as consultas precisam do banco. É a fronteira entre a lógica das ferramentas (`handlers/`), que monta a
 * proveniência, as versões e a cobertura, e o banco (`neo4j/`, a única parte com Cypher). Trocar de banco é
 * escrever outra implementação desta interface.
 *
 * Regras de toda implementação: lê numa transação só de leitura; as afirmações (relações e Claim) passam pelo
 * retrato `vis` (a regra está em `view.ts`), e os nós, quando o método recebe `vis`, também; nós e afirmações saem
 * como os registros guardados (`RawNode`, `RawRel`), sem converter. Os tipos de nó e de relação vêm só do modelo.
 */
/** Um nível de domínio (DomainLevel) afirmado por AT_LEVEL. */
export type DomainLevelRow = { key: string; name?: string; order?: number };

export interface GraphReader {
  // Nós e relações, usados por todas as ferramentas.

  /** Os nós das chaves, com as afirmações de existência (todas, sem o filtro do retrato) e os apelidos. */
  nodes(keys: string[]): Promise<NodeRow[]>;
  /** As pontas das chaves que existem. */
  nodeRefs(keys: string[]): Promise<RawNode[]>;
  /** Relações de um tipo, numa direção, a partir de cada chave, em ordem de nó do outro lado e de fonte. */
  relations(keys: string[], type: RelationType, dir: Dir, vis: Vis): Promise<OwnedRelRow[]>;
  /** Quantos nós distintos cada chave alcança por um tipo de relação que sai dela. */
  countRelations(keys: string[], type: RelationType, vis: Vis): Promise<Map<string, number>>;

  // Resolução de referências e do retrato.

  /** A chave canônica de cada referência que é chave ou apelido de um nó; as outras ficam fora do mapa. */
  canonicalKeys(refs: string[]): Promise<Map<string, string>>;
  /**
   * Nós dos tipos pedidos com o nome igual a `ref` (sem diferenciar maiúsculas), ou cuja chave ou apelido é
   * `<prefixo>:<ref>` ou termina em `/<ref>` ou `:<ref>`. Em ordem de chave, até `limit`.
   */
  refCandidates(ref: string, types: readonly NodeType[], prefixes: string[], limit: number): Promise<RefCandidate[]>;
  /** As implantações current no ambiente, em ordem de componente e versão. */
  deploymentsIn(environment: string): Promise<{ component: string; version: string; commit: string }[]>;
  /** Os escopos congelados de cada par componente e commit. */
  frozenScopes(pairs: { component: string; commit: string }[]): Promise<{ source: string; scopeKey: string; component: string }[]>;
  /** APIs e tópicos com a chave começando por `prefix`, vivos no retrato; `key` entra sempre. */
  interfaceVersions(prefix: string, vis: Vis, key?: string): Promise<{ key: string; version: string | null }[]>;

  // Cobertura: quais fontes afirmam hoje um tipo de fato, na linha principal.

  /** Por fonte, as afirmações current de existência de nós destes tipos. */
  claimSources(types: NodeType[]): Promise<SourceRow[]>;
  /** Por fonte, as afirmações current de um tipo de relação. */
  relationSources(type: RelationType): Promise<SourceRow[]>;

  // Mapa de domínios.

  /** Os domínios vivos no retrato, em ordem de chave, cada um com os domínios de que faz parte (PART_OF). */
  domainRows(vis: Vis): Promise<{ key: string; name?: string; parents: string[]; levels: DomainLevelRow[] }[]>;
  /** Os componentes vivos no retrato, em ordem de chave, cada um com os domínios a que chega pelo sistema (PART_OF → PART_OF). */
  componentDomainRows(vis: Vis): Promise<{ key: string; name?: string; kind?: string; domains: string[] }[]>;
  /** Todas as dependências entre componentes (as vias do `dependencyRows`), uma linha por par, com os tipos de via. */
  dependencyPairRows(vis: Vis): Promise<{ from: string; to: string; kinds: string[] }[]>;

  // Componentes.

  /** As chaves dos componentes vivos no retrato, em ordem, até `limit`. */
  componentKeys(vis: Vis, limit: number): Promise<string[]>;
  /**
   * Os componentes que chegam ao alvo e o caminho de cada um: `domain`, pelo sistema (PART_OF → PART_OF), com os subdomínios; `team`,
   * pelo dono (OWNED_BY) num grupo até `maxDepth` níveis abaixo do alvo; `technology`, pela stack (BUILT_WITH), pelo
   * motor que o código usa (USES_TECHNOLOGY) ou pelo recurso usado num ambiente, direto ou pela instância em que ele está
   * (USES_RESOURCE → [HOSTED_ON →] RUNS); `type`, pelo tipo
   * (OF_TYPE) no alvo ou num tipo até `maxDepth` níveis abaixo dele; `channel`, pela composição do canal (COMPOSES).
   */
  componentPaths(by: "domain" | "team" | "technology" | "type" | "channel", target: string, vis: Vis, maxDepth: number): Promise<PathRow[]>;
  /** Quantos componentes de um `kind` estão vivos no retrato. */
  countComponentsOfKind(kind: string, vis: Vis): Promise<number>;
  /** Os retratos da linha principal de um componente que dizem o commit, do mais recente para o mais antigo. */
  lineRevisions(component: string): Promise<{ commit: string; version: string | null; observedAt: string }[]>;
  /** Dos commits, os que têm retrato congelado do componente. */
  frozenCommits(component: string, commits: string[]): Promise<string[]>;

  // Dependências entre componentes.

  /**
   * Um nível de dependências lógicas: em `out`, de que os componentes de `keys` dependem; em `in`, quem depende
   * deles. Uma linha por par de afirmações (a de quem depende e a de quem oferece); um componente não depende de si.
   */
  dependencyRows(keys: string[], dir: Dir, vis: Vis): Promise<DependencyRow[]>;
  /**
   * Usos diretos ou não (DEPENDS_ON) de pacotes que outro componente gera (PRODUCES): em `out`, o que os componentes
   * de `keys` usam; em `in`, quem usa o que eles geram. Só quem usa precisa estar vivo no retrato.
   */
  libraryLinkRows(keys: string[], dir: Dir, vis: Vis): Promise<LibraryLinkRow[]>;

  // APIs e contratos.

  /** Quem consome (CONSUMES) cada API. */
  consumeRows(apis: string[], vis: Vis): Promise<ConsumerRow[]>;
  /**
   * Quem chama (CALLS) os endpoints (HAS_ENDPOINT) de cada API. `endpoint` fica só com esse endpoint; `consumersOf`,
   * só com quem também consome (CONSUMES) uma dessas APIs.
   */
  callRows(apis: string[], filter: { endpoint: string | null; consumersOf: string[] | null }, vis: Vis): Promise<ConsumerRow[]>;
  /**
   * Os endpoints das APIs que casam com `ref`: "MÉTODO /caminho" (sem diferenciar maiúsculas), o último segmento da
   * chave ou o `operationId`.
   */
  endpointsMatching(apis: string[], ref: string, vis: Vis): Promise<string[]>;

  // Organização.

  /** Os grupos vivos que não fazem parte de outro grupo, em ordem, até `limit`. */
  rootGroups(vis: Vis, limit: number): Promise<string[]>;
  /**
   * Pessoas vivas, em ordem de nome, até `limit`. `text` (já em minúsculas; vazio não filtra) contido no nome ou na
   * chave; `group`, só os membros diretos dele.
   */
  peopleKeys(filter: { text: string; group: string | null }, vis: Vis, limit: number): Promise<string[]>;

  // Rotas.

  /** As rotas (ROUTES) para o host, sem diferenciar maiúsculas: o recurso de entrada, o destino e a afirmação. */
  routeRows(host: string, vis: Vis): Promise<{ entry: RawNode; node: RawNode; rel: RawRel }[]>;

  // Busca de nós.

  /**
   * Busca lexical (ver `nodesFind`): `text` (já em minúsculas; vazio não filtra) contido no nome, na chave ou num
   * apelido. Ordem: nome igual, último segmento da chave ou de um apelido igual, nome começando pelo texto, o resto;
   * no empate, componentes primeiro, depois a chave mais curta. Até `limit`.
   */
  findNodes(filter: { text: string; types: NodeType[] | null; referencedOnly: boolean }, vis: Vis, limit: number): Promise<FoundRow[]>;
  /** Todas as relações de um nó, para os dois lados, em ordem de tipo, saída antes da entrada, nó e fonte. */
  nodeRelationRows(key: string, vis: Vis): Promise<{ type: string; out: boolean; node: RawNode; rel: RawRel }[]>;

  // Fontes e cargas.

  /** As partes do nó que deixam de existir junto com ele (ver `partsOf`), com a relação de posse e o dono. */
  nodePartRows(key: string): Promise<{ node: RawNode; via: string; of: string }[]>;
  /** Os escopos carregados (de uma fonte ou de todas), com a última carga de cada um, em ordem de fonte e escopo. */
  scopeRows(source: string | null): Promise<ScopeRow[]>;
  /**
   * As cargas mais recentes (de uma fonte ou de todas), até `limit`, sem a lista de mudanças. `changedOnly`: só as
   * que criaram, alteraram ou tiraram do retrato algum fato.
   */
  loadRows(source: string | null, limit: number, changedOnly: boolean): Promise<Record<string, unknown>[]>;
  /** Uma carga, com as propriedades como o banco guarda (`counts` e `changes` em JSON); null se não existe. */
  loadRow(id: string): Promise<Record<string, unknown> | null>;
  /** A carga do mesmo escopo e fonte imediatamente anterior a `before` (pela data de recebimento). */
  previousLoadRow(source: string, scopeKey: string, before: string): Promise<{ id: string; observedAt: string; receivedAt: string } | null>;
  /**
   * Os escopos da linha principal que ainda afirmam o nó, por fonte: se afirmam o próprio nó e quantas relações
   * current dele (para qualquer lado), sem as rejeitadas. É o que mantém o nó no retrato atual.
   */
  nodeScopeRows(key: string): Promise<{ scopeKey: string; source: string; node: boolean; relations: number }[]>;
  /** As fontes que carregaram em cada escopo, com o último retrato. */
  scopeSourceRows(scopeKeys: string[]): Promise<{ scopeKey: string; source: string; lastObservedAt: string }[]>;
  /**
   * O que mais cada escopo afirma hoje, além do nó `except`: os nós declarados e as pontas das relações current,
   * contados por tipo, com até `sample` de cada tipo.
   */
  scopeContentRows(scopeKeys: string[], except: string, sample: number): Promise<{ scopeKey: string; type: string; count: number; nodes: RawNode[] }[]>;
  /** Os nós com estas chaves (os que existem), com a vigência. */
  nodeStatusRows(keys: string[]): Promise<{ node: RawNode; status: string }[]>;
  /** As decisões vigentes da curadoria sobre fatos que tocam estes nós. */
  activeCurationRows(keys: string[]): Promise<CurationRow[]>;
  /** Quantos nós há de cada tipo e status, em ordem de tipo. */
  nodeCountRows(): Promise<{ type: string; status: string; n: number }[]>;
  /** As fontes da linha principal: quantos escopos e o retrato mais recente, em ordem de fonte. */
  loadedSourceRows(): Promise<{ source: string; scopes: number; lastObservedAt: string }[]>;

  // Divergências, na linha principal e só entre afirmações current.

  /**
   * A mesma relação lógica (mesmos nós e propriedades de identidade) com mais de uma afirmação. `key` fica só com
   * as relações que tocam o nó. Em ordem de nó de origem e de destino.
   */
  repeatedRelationRows(type: RelationType, identityProps: string[], key: string | null): Promise<{ from: RawNode; node: RawNode; rels: RawRel[] }[]>;
  /** Nós dos tipos `fromTypes` com mais de um alvo para o tipo de relação, com todas as afirmações, em ordem de nó. */
  multiTargetRows(type: RelationType, fromTypes: NodeType[], key: string | null): Promise<{ from: RawNode; rows: { node: RawNode; rel: RawRel }[] }[]>;
}

export type Dir = "out" | "in";

/** Um nó como o banco guarda: `key`, `type` e as propriedades. */
export type RawNode = Record<string, unknown>;
/** Uma afirmação (relação ou Claim) como o banco guarda: a proveniência e as propriedades. */
export type RawRel = Record<string, unknown>;

export type NodeRow = { props: RawNode; claims: RawRel[]; aliases: string[] };
export type OwnedRelRow = { owner: string; node: RawNode; rel: RawRel };
export type RefCandidate = { key: string; type: NodeType; name: string | null; status: string };
export type SourceRow = { source: string; scopes: string[]; last: string };
export type PathRow = { component: string; hops: RelRow[] };
export type ConsumerRow = { consumer: RawNode; type: RelationType; node: RawNode; rel: RawRel };
export type LibraryLinkRow = { user: string; producer: string; node: RawNode; rel: RawRel };
export type FoundRow = { node: RawNode; status: string; referenced: boolean; alias: string | null };

/** `from` depende de `to` por `via` (a API, o endpoint ou o tópico), com a afirmação de cada ponta. */
export type DependencyRow = {
  from: string;
  to: string;
  kind: "CONSUMES" | "CALLS" | "SUBSCRIBES";
  via: RawNode;
  /** Em CALLS, a API de `to` que tem o endpoint. */
  api: RawNode | null;
  endpoint: { method: string | null; path: string | null } | null;
  dependent: { type: RelationType; rel: RawRel };
  provider: { type: RelationType; rel: RawRel };
};

/** Uma decisão da curadoria: sobre a existência de um nó ou sobre uma relação, com a identidade dela. */
export type CurationRow = {
  id: string;
  kind: "confirm" | "reject";
  by: string;
  reason: string;
  at: string;
  node: string | null;
  relation: { type: string; from: string; to: string; identity: Record<string, unknown> } | null;
};

export type ScopeRow = {
  source: string;
  scopeKey: string;
  lastObservedAt: string;
  receivedAt: string | null;
  counts: string | null;
  retiredBy: string | null;
  reason: string | null;
  revisionOf: string | null;
  commit: string | null;
  version: string | null;
  frozen: boolean;
  producer: string | null;
  producerVersion: string | null;
  /** Estado das afirmações do último retrato do escopo. */
  state: SnapshotState;
};
