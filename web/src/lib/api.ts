import {
  PanoramaGraphClient,
  PanoramaGraphError,
  type AliasResult,
  type ApiKey,
  type ApiKeyCreated,
  type ApiKeyRequest,
  type AuthSession,
  type Curation,
  type CurationRequest,
  type MergeResult,
  type NodeRetirementResult,
  type QueryName,
  type RetireResult,
} from "@panorama-graph/sdk";

/**
 * Cliente das consultas do grafo: `POST /v1/queries/<ferramenta>`, as mesmas que os agentes chamam pelo MCP, com os
 * mesmos argumentos e a mesma resposta. O console não tem consulta própria: o que ele mostra, um agente também vê.
 */
export const GRAPH_API_URL = ((import.meta.env.VITE_GRAPH_API_URL as string | undefined) || "http://localhost:3200").replace(/\/+$/, "");

// O cookie da sessão (SSO) vai junto: a API fica em outra origem.
const client = new PanoramaGraphClient({ baseUrl: GRAPH_API_URL, credentials: "include" });

/** Erro da consulta (formato único do grafo: error, code, status, details), com os candidatos no 409 de nome ambíguo. */
export class GraphError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly candidates?: { key: string; name?: string }[],
  ) {
    super(message);
  }
}

/**
 * Uma consulta. Os argumentos vêm montados pela tela (com `detail` e `includeStale` só para quem os aceita), por isso
 * entram sem o tipo de cada ferramenta; a resposta é a que a tela declara.
 */
export async function runQuery<T>(tool: QueryName, args: Record<string, unknown>): Promise<T> {
  try {
    return (await client.query(tool, args as never)) as T;
  } catch (e) {
    if (!(e instanceof PanoramaGraphError)) throw e;
    if (e.code === "unreachable") throw new GraphError(`Não foi possível falar com o grafo em ${GRAPH_API_URL}.`, 0);
    const candidates = Array.isArray(e.details?.candidates) ? (e.details.candidates as { key: string; name?: string }[]) : undefined;
    throw new GraphError(e.message, e.status, candidates);
  }
}

/** Converte o erro do SDK no da tela. */
function graphError(e: unknown): unknown {
  if (!(e instanceof PanoramaGraphError)) return e;
  if (e.code === "unreachable") return new GraphError(`Não foi possível falar com o grafo em ${GRAPH_API_URL}.`, 0);
  return new GraphError(e.message, e.status);
}

/** Confirma ou rejeita um fato inferido, em nome de quem está na sessão. */
export async function curate(kind: "confirm" | "reject", req: CurationRequest): Promise<Curation> {
  try {
    return await (kind === "confirm" ? client.confirm(req) : client.reject(req));
  } catch (e) {
    throw graphError(e);
  }
}

/** Revoga uma confirmação ou uma rejeição. */
export async function revokeCuration(id: string, reason: string): Promise<Curation> {
  try {
    return await client.revoke(id, reason);
  } catch (e) {
    throw graphError(e);
  }
}

/** Mescla `from` em `into`: `from` deixa de existir e vira apelido de `into`, em nome de quem está na sessão. */
export async function mergeNodes(from: string, into: string, reason: string): Promise<MergeResult> {
  try {
    return await client.merge({ from, into, reason });
  } catch (e) {
    throw graphError(e);
  }
}

/** Registra outra chave para o nó, em nome de quem está na sessão. */
export async function addAlias(key: string, alias: string, reason: string): Promise<AliasResult> {
  try {
    return await client.addAlias(key, alias, reason);
  } catch (e) {
    throw graphError(e);
  }
}

/** O nó deixou de existir: ele e as partes escolhidas viram stale, em nome de quem está na sessão. */
export async function retireNode(key: string, parts: string[], reason: string, evidence: string): Promise<NodeRetirementResult> {
  try {
    return await client.retireNode(key, { parts, reason, evidence });
  } catch (e) {
    throw graphError(e);
  }
}

/**
 * Aposenta o escopo em todas as fontes que carregaram nele, em nome de quem está na sessão: o que elas afirmavam vira
 * stale. Deixou de existir agora: o `observedAt` é o momento do pedido.
 */
export async function retireScope(scope: Record<string, string>, reason: string, evidence: string): Promise<RetireResult> {
  try {
    return await client.retireScope({ scope, observedAt: new Date().toISOString(), reason, evidence });
  } catch (e) {
    throw graphError(e);
  }
}

/** As chaves de API da instância, sem os segredos (só quem administra). */
export async function listApiKeys(): Promise<ApiKey[]> {
  try {
    return (await client.listApiKeys()).keys;
  } catch (e) {
    throw graphError(e);
  }
}

/** Cria uma chave de API, em nome de quem está na sessão: o segredo vem só nesta resposta. */
export async function createApiKey(req: ApiKeyRequest): Promise<ApiKeyCreated> {
  try {
    return await client.createApiKey(req);
  } catch (e) {
    throw graphError(e);
  }
}

/** Revoga uma chave de API, com o motivo, em nome de quem está na sessão. */
export async function revokeApiKey(id: string, reason: string): Promise<ApiKey> {
  try {
    return await client.revokeApiKey(id, reason);
  } catch (e) {
    throw graphError(e);
  }
}

/** O modo de autenticação da instância e quem está na sessão. */
export async function fetchSession(): Promise<AuthSession> {
  try {
    return await client.me();
  } catch (e) {
    if (e instanceof PanoramaGraphError && e.code === "unreachable") throw new GraphError(`Não foi possível falar com o grafo em ${GRAPH_API_URL}.`, 0);
    throw e;
  }
}

/** Entrar pelo SSO e voltar para `returnTo`. */
export const loginUrl = (returnTo: string) => client.loginUrl(returnTo);

/** Sair da sessão e do provedor, e voltar para `returnTo`. */
export const logoutUrl = (returnTo: string) => client.logoutUrl(returnTo);
