import { ApiError } from "../../errors";
import { NODE_TYPES } from "../../model/model";
import { groupEdges, toNodeRef, type NodeRef, type RelRow } from "../facts";
import { familyMembers, familyOf, type InterfaceVersion } from "../families";
import type { Dir, GraphReader } from "../reader";
import { resolveRef } from "../resolveRef";
import { resolveView, stampVersions, type Vis } from "../view";
import { edges, edgesOf, environmentOf, nodeView, nodeViews, type StaleOpt } from "./shared";

/**
 * Quem consome uma API: CONSUMES na API e CALLS nos endpoints dela. `ref` pode ser a API ou o componente
 * que a oferece (vale para todas as APIs dele). `endpoint` restringe às chamadas a um endpoint.
 *
 * Versão na infraestrutura (VERSION_OF): a API exposta com a versão no nome (`servico-xpto-v2`) não tem endpoints
 * próprios, e sim os da API do código. Pedida a versão, vêm os endpoints da API do código, chamados por quem consome
 * aquela versão; pedida a API do código (ou o componente), vêm também os consumidores de cada versão exposta.
 *
 * Pedida uma API, `versions` traz as versões da mesma API (a família, ver `families.ts`); com `allVersions`, os
 * consumidores de todas elas, cada um na versão que consome.
 */
export async function apiConsumers(r: GraphReader, ref: string, opts: { endpoint?: string; allVersions?: boolean } & StaleOpt = {}) {
  const s = await resolveView(r, opts);
  const target = await resolveRef(r, ref, ["Api", "Component"]);
  const family = target.type === "Api" ? familyOf(target.key) : null;
  const versions: InterfaceVersion[] | undefined = family ? await familyMembers(r, family, s, target.key) : undefined;
  const all = !!opts.allVersions && target.type === "Api";
  const base =
    target.type === "Api"
      ? all && versions
        ? versions.map((v) => v.key)
        : [target.key]
      : (await edges(r, target.key, "PROVIDES", "out", s)).map((e) => e.node.key);
  const linked = async (dir: Dir) => [...(await edgesOf(r, base, "VERSION_OF", dir, s)).values()].flat().map((e) => e.node.key);
  const exposedAs = await linked("in");
  const codeApis = await linked("out");
  const apis = [...new Set([...base, ...exposedAs])];
  const withEndpoints = [...new Set([...base, ...codeApis])];
  // A versão exposta pedida sozinha: só as chamadas de quem a consome, e não as das outras versões.
  const onlyConsumersOf = target.type === "Api" && !all && codeApis.length > 0 ? [target.key] : null;

  let endpointKey: string | null = null;
  if (opts.endpoint) endpointKey = await resolveEndpoint(r, opts.endpoint, withEndpoints, s);

  const consumes = endpointKey ? [] : await r.consumeRows(apis, s);
  const calls = await r.callRows(withEndpoints, { endpoint: endpointKey, consumersOf: onlyConsumersOf }, s);

  const byConsumer = new Map<string, { component: NodeRef; rows: RelRow[] }>();
  for (const { consumer, type, node, rel } of [...consumes, ...calls]) {
    const k = consumer.key as string;
    if (!byConsumer.has(k)) byConsumer.set(k, { component: toNodeRef(consumer), rows: [] });
    byConsumer.get(k)!.rows.push({ type, node, rel });
  }
  const consumers = [...byConsumer.values()]
    .sort((a, b) => a.component.key.localeCompare(b.component.key))
    .map(({ component, rows }) => {
      const grouped = groupEdges(rows, "out");
      return {
        component,
        consumes: grouped.filter((e) => e.type === "CONSUMES"),
        calls: grouped.filter((e) => e.type === "CALLS"),
      };
    });
  return stampVersions({
    ...environmentOf(s),
    target: target.key,
    ...(versions ? { versions } : {}),
    ...(all ? { allVersions: true as const } : {}),
    apis,
    ...(endpointKey ? { endpoint: endpointKey } : {}),
    consumers,
  }, s);
}

/**
 * Contrato de uma API. `ref` pode ser a API ou o componente que a oferece. Sem `endpoint`: as APIs com os
 * contratos (SPECIFIED_BY) e os endpoints, sem o conteúdo, cada um dizendo se tem contrato. Com `endpoint`:
 * o contrato daquela operação (parâmetros, corpo, respostas e schemas), com as afirmações de HAS_ENDPOINT.
 */
export async function contractGet(r: GraphReader, ref: string, opts: { endpoint?: string } & StaleOpt = {}) {
  const s = await resolveView(r, opts);
  const target = await resolveRef(r, ref, ["Api", "Component"]);
  const apis =
    target.type === "Api"
      ? [target.key]
      : (await edges(r, target.key, "PROVIDES", "out", s)).map((e) => e.node.key);

  if (opts.endpoint) {
    const key = await resolveEndpoint(r, opts.endpoint, apis, s);
    const [view, declaredBy] = await Promise.all([nodeView(r, key, s), edges(r, key, "HAS_ENDPOINT", "in", s)]);
    const { contract: raw, ...props } = view.props;
    const contracts = await edgesOf(r, declaredBy.map((e) => e.node.key), "SPECIFIED_BY", "out", s);
    return {
      ...environmentOf(s),
      target: target.key,
      endpoint: { ...view, props },
      apis: declaredBy.map((e) => ({ ...e, contracts: contracts.get(e.node.key) ?? [] })),
      ...(typeof raw === "string"
        ? { contract: JSON.parse(raw) as unknown }
        : {
            coverage: {
              contract: {
                what: "contrato do endpoint (parâmetros, corpo, respostas)",
                note:
                  "Nenhuma fonte publicou o contrato deste endpoint (ex.: ele só aparece nas chamadas de quem o " +
                  "consome). Vazio aqui quer dizer sem dados, não que não existe.",
              },
            },
          }),
    };
  }

  const [apiViews, contracts, endpoints] = await Promise.all([
    nodeViews(r, apis, s),
    edgesOf(r, apis, "SPECIFIED_BY", "out", s),
    edgesOf(r, apis, "HAS_ENDPOINT", "out", s),
  ]);
  // As propriedades vêm do retrato da consulta: no recorte de um ambiente, as da versão implantada.
  const endpointKeys = [...endpoints.values()].flat().map((e) => e.node.key);
  const byKey = new Map((await nodeViews(r, endpointKeys, s)).map((v) => [v.key, v.props]));
  const detail = (key: string) => {
    const p = byKey.get(key);
    if (!p) return {};
    const out: Record<string, unknown> = { hasContract: typeof p.contract === "string" };
    for (const k of ["method", "path", "operationId", "description"]) if (p[k] != null) out[k] = p[k];
    return out;
  };
  return {
    ...environmentOf(s),
    target: target.key,
    apis: apiViews.map((api) => ({
      api,
      contracts: contracts.get(api.key) ?? [],
      endpoints: (endpoints.get(api.key) ?? []).map((e) => ({ ...e, ...detail(e.node.key) })),
    })),
    detail: "o conteúdo do contrato vem por endpoint: chame de novo com endpoint (chave ou \"MÉTODO /caminho\").",
  };
}

/**
 * Endpoint pela chave ou apelido, ou por "MÉTODO /caminho" ou `operationId` entre os endpoints das APIs, no retrato
 * da consulta (um endpoint que só existe numa versão implantada só se acha no recorte daquele ambiente).
 */
async function resolveEndpoint(r: GraphReader, ref: string, apis: string[], vis: Vis): Promise<string> {
  if (ref.startsWith(`${NODE_TYPES.Endpoint.prefix}:`)) return (await resolveRef(r, ref, ["Endpoint"])).key;
  const keys = await r.endpointsMatching(apis, ref.trim(), vis);
  if (keys.length === 0) throw new ApiError(404, `Endpoint "${ref}" não encontrado nas APIs ${apis.join(", ")}`);
  if (keys.length > 1) throw new ApiError(409, `Endpoint "${ref}" é ambíguo: informe a chave`, { candidates: keys.map((key) => ({ key })) }, "ambiguous");
  return keys[0];
}
