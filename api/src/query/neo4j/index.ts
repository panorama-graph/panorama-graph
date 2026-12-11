import type { ManagedTransaction } from "neo4j-driver";
import type { GraphReader } from "../reader";
import { apiReads } from "./apis";
import { componentReads } from "./components";
import { dependencyReads } from "./dependencies";
import { domainReads } from "./domains";
import { graphReads } from "./graph";
import { nodeReads } from "./nodes";
import { orgReads } from "./org";
import { sourceReads } from "./sources";

/** O leitor do grafo sobre uma transação de leitura do Neo4j: as consultas em Cypher, uma parte por área. */
export function neo4jReader(tx: ManagedTransaction): GraphReader {
  return {
    ...graphReads(tx),
    ...componentReads(tx),
    ...dependencyReads(tx),
    ...domainReads(tx),
    ...apiReads(tx),
    ...orgReads(tx),
    ...nodeReads(tx),
    ...sourceReads(tx),
  };
}
