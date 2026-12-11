import type { GraphDb } from "../db/neo4j";
import type { NodeType, RelationType } from "../model/model";
import { apiConsumers, contractGet } from "./handlers/apis";
import { componentCompare } from "./handlers/compare";
import { channelGet, componentTypes } from "./handlers/channels";
import { componentGet, componentsList } from "./handlers/components";
import { datasetGet } from "./handlers/datasets";
import { domainMap } from "./handlers/domains";
import { componentDependencies, componentDependenciesOfKind } from "./handlers/dependencies";
import { componentLibraries, libraryUsage } from "./handlers/libraries";
import { nodeGet, nodesFind } from "./handlers/nodes";
import { nodeParts, nodeScopes } from "./handlers/nodeScopes";
import { orgStructure, peopleList } from "./handlers/org";
import { architectureOverview } from "./handlers/overview";
import { routeGet } from "./handlers/routes";
import type { StaleOpt } from "./handlers/shared";
import { loadGet } from "./handlers/loads";
import { factDivergences, sourcesStatus } from "./handlers/sources";
import { topicGet } from "./handlers/topics";
import { neo4jReader } from "./neo4j";
import type { GraphReader } from "./reader";

/**
 * Consultas de leitura sobre o grafo, uma por ferramenta, cada uma numa transação de leitura. A lógica de cada
 * ferramenta fica em `handlers/` e lê o banco só pelo `GraphReader` (`reader.ts`); o Cypher fica em `neo4j/`. Esta
 * classe só abre a transação e entrega o leitor: é aqui que outro banco entraria.
 */
export class QueryService {
  constructor(private readonly db: GraphDb) {}

  private read<T>(work: (r: GraphReader) => Promise<T>): Promise<T> {
    return this.db.readTx((tx) => work(neo4jReader(tx)));
  }

  componentGet(ref: string, opts: StaleOpt = {}) {
    return this.read((r) => componentGet(r, ref, opts));
  }

  componentsList(filters: { domain?: string; team?: string; kind?: string; technology?: string; type?: string; channel?: string } & StaleOpt) {
    return this.read((r) => componentsList(r, filters));
  }

  componentTypes(opts: StaleOpt = {}) {
    return this.read((r) => componentTypes(r, opts));
  }

  channelGet(ref: string, opts: StaleOpt = {}) {
    return this.read((r) => channelGet(r, ref, opts));
  }

  apiConsumers(ref: string, opts: { endpoint?: string; allVersions?: boolean } & StaleOpt = {}) {
    return this.read((r) => apiConsumers(r, ref, opts));
  }

  contractGet(ref: string, opts: { endpoint?: string } & StaleOpt = {}) {
    return this.read((r) => contractGet(r, ref, opts));
  }

  componentDependencies(ref: string, opts: { direction?: "out" | "in" | "both"; depth?: number } & StaleOpt = {}) {
    return this.read((r) => componentDependencies(r, ref, opts));
  }

  componentDependenciesOfKind(ref: string, opts: { kind: string; direction?: "out" | "in" | "both"; depth?: number } & StaleOpt) {
    return this.read((r) => componentDependenciesOfKind(r, ref, opts));
  }

  topicGet(ref: string, opts: { allVersions?: boolean } & StaleOpt = {}) {
    return this.read((r) => topicGet(r, ref, opts));
  }

  datasetGet(ref: string, opts: StaleOpt = {}) {
    return this.read((r) => datasetGet(r, ref, opts));
  }

  orgStructure(opts: { group?: string; depth?: number } & StaleOpt = {}) {
    return this.read((r) => orgStructure(r, opts));
  }

  peopleList(opts: { group?: string; text?: string; limit?: number } & StaleOpt = {}) {
    return this.read((r) => peopleList(r, opts));
  }

  libraryUsage(ref: string, opts: { versionRange?: string; direct?: boolean } & StaleOpt = {}) {
    return this.read((r) => libraryUsage(r, ref, opts));
  }

  componentLibraries(ref: string, opts: { transitive?: boolean; unused?: boolean } & StaleOpt = {}) {
    return this.read((r) => componentLibraries(r, ref, opts));
  }

  routeGet(host: string, opts: { path?: string } & StaleOpt = {}) {
    return this.read((r) => routeGet(r, host, opts));
  }

  domainMap(opts: { domain?: string; team?: string; environment?: string } & StaleOpt = {}) {
    return this.read((r) => domainMap(r, opts));
  }

  architectureOverview(filters: { domain?: string; team?: string; component?: string; depth?: number; environment?: string } & StaleOpt = {}) {
    return this.read((r) => architectureOverview(r, filters));
  }

  componentCompare(ref: string, opts: { from?: string; to?: string } = {}) {
    return this.read((r) => componentCompare(r, ref, opts));
  }

  nodesFind(opts: { text?: string; types?: NodeType[]; referencedOnly?: boolean; limit?: number } & StaleOpt = {}) {
    return this.read((r) => nodesFind(r, opts));
  }

  nodeGet(ref: string, opts: StaleOpt = {}) {
    return this.read((r) => nodeGet(r, ref, opts));
  }

  nodeParts(ref: string) {
    return this.read((r) => nodeParts(r, ref));
  }

  nodeScopes(ref: string) {
    return this.read((r) => nodeScopes(r, ref));
  }

  sourcesStatus(opts: { source?: string; limit?: number; changedOnly?: boolean } = {}) {
    return this.read((r) => sourcesStatus(r, opts));
  }

  loadGet(id: string, opts: { limit?: number } = {}) {
    return this.read((r) => loadGet(r, id, opts));
  }

  factDivergences(opts: { relationType?: RelationType; node?: string; limit?: number } = {}) {
    return this.read((r) => factDivergences(r, opts));
  }
}
