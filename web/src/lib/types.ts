/**
 * Formas das respostas das consultas do grafo (`POST /v1/queries/<ferramenta>`), como a API as devolve com
 * `detail: "full"`. Vêm do SDK (`@panorama-graph/sdk`), gerado do contrato da API; aqui ficam só os nomes que
 * as telas usam para as partes de cada resposta.
 */
import type {
  ApiConsumersResult,
  ArchitectureOverviewResult,
  ChannelGetResult,
  ComponentTypesResult,
  ComponentCompareResult,
  ComponentDependenciesResult,
  ComponentGetResult,
  ComponentLibrariesResult,
  ComponentsListResult,
  ContractGetResult,
  DatasetGetResult,
  DomainMapResult,
  FactDivergencesResult,
  LibraryUsageResult,
  LoadGetResult,
  NodeGetResult,
  NodeScopesResult,
  NodePartsResult,
  NodesFindResult,
  OrgStructureResult,
  SourcesStatusResult,
  TopicGetResult,
} from "@panorama-graph/sdk";

export type {
  Coverage,
  DataUse,
  DependencyEdge,
  DependencyFacts,
  DependencyHop,
  Edge,
  EndpointRef,
  Fact,
  LibraryUse,
  LoadCounts,
  NodeRef,
  NodeView,
  OrgNode,
} from "@panorama-graph/sdk";

/** Mapa de domínios: a árvore, os blocos do recorte e as dependências contadas entre eles. */
export type DomainMap = DomainMapResult;
export type DomainMapItem = DomainMap["items"][number];
export type DomainMapLink = DomainMap["links"][number];

export type Overview = ArchitectureOverviewResult;
export type OverviewComponent = Overview["components"][number];
export type OverviewDependency = Overview["dependencies"][number];
export type OverviewVia = OverviewDependency["via"][number];
export type Slim = OverviewComponent["owners"][number];
export type OverviewSystem = OverviewComponent["systems"][number];
export type OverviewResource = OverviewComponent["resources"][number];
/** Instância em que o recurso ou o tópico está (`HOSTED_ON`), com o componente de infraestrutura dela. */
export type OverviewHost = OverviewResource["hostedOn"][number];
/** Componente de infraestrutura de que uma instância é a implantação no ambiente (`INSTANCE_OF`). */
export type InstanceOf = NonNullable<OverviewResource["instanceOf"]>;

export type Dependencies = ComponentDependenciesResult;
/** Com `kind`: só os componentes daquele tipo, com os caminhos; sem: o grafo de dependências. */
export type DependenciesOfKind = Extract<Dependencies, { kind: string }>;
export type DependencyGraph = Exclude<Dependencies, DependenciesOfKind>;
export type ComponentGet = ComponentGetResult;
/** Uma implantação do componente (DEPLOYED_IN): ambiente, versão, commit e se o grafo tem o retrato dela. */
export type Deployment = ComponentGet["deployments"][number];
export type ComponentCompare = ComponentCompareResult;
export type ComponentsList = ComponentsListResult;
/** Os tipos de componente da organização, em árvore, com o alcance. */
export type ComponentTypes = ComponentTypesResult;
export type ComponentTypeRow = ComponentTypes["types"][number];
/** Um canal: tipo, dono, a base e os módulos, e os componentes por trás. */
export type ChannelGet = ChannelGetResult;
export type ApiConsumers = ApiConsumersResult;

/** Sem endpoint: as APIs, os contratos e os endpoints; com endpoint: o contrato daquela operação. */
export type ContractList = Extract<ContractGetResult, { detail: string }>;
export type ContractOne = Exclude<ContractGetResult, ContractList>;
export type ContractEndpoint = ContractList["apis"][number]["endpoints"][number];

export type TopicGet = TopicGetResult;
export type DatasetGet = DatasetGetResult;
export type LibraryUsage = LibraryUsageResult;
export type ComponentLibraries = ComponentLibrariesResult;
export type OrgStructure = OrgStructureResult;

export type NodesFind = NodesFindResult;
export type FoundNode = NodesFind["nodes"][number];

export type NodeGet = NodeGetResult;
/** Os escopos que ainda afirmam um nó, com as fontes e o que mais cada um afirma. */
export type NodeScopes = NodeScopesResult;
export type NodeScope = NodeScopes["scopes"][number];
/** O que deixa de existir junto com um nó: as partes, com a relação de posse e o dono. */
export type NodeParts = NodePartsResult;
export type NodePart = NodeParts["parts"][number];
export type RelationGroup = NodeGet["relations"][number];

export type SourcesStatus = SourcesStatusResult;
export type ScopeStatus = SourcesStatus["sources"][number]["scopes"][number];

export type FactDivergences = FactDivergencesResult;
export type Divergence = FactDivergences["divergences"][number];

export type LoadGet = LoadGetResult;
/** Uma afirmação que a carga criou, mudou ou tirou do retrato, com a decisão vigente da curadoria sobre o fato. */
export type LoadChange = LoadGet["changes"][number];
