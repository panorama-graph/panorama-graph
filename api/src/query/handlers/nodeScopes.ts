import { ApiError } from "../../errors";
import { NODE_TYPE_NAMES } from "../../model/model";
import { toNodeRef } from "../facts";
import type { GraphReader } from "../reader";
import { resolveRef } from "../resolveRef";
import { parseScope } from "./shared";

const SAMPLE = 5;

/**
 * O que mantém um nó no retrato atual: os escopos da linha principal que ainda o afirmam (o próprio nó ou relações
 * dele), com as fontes de cada um e o que mais o escopo afirma. Aposentar um escopo vale para todas as fontes dele e
 * para tudo o que ele afirma: por isso cada escopo traz os outros nós, e quantos são do mesmo tipo que o nó.
 */
export async function nodeScopes(r: GraphReader, ref: string) {
  const { key } = await resolveRef(r, ref, NODE_TYPE_NAMES);
  const [found] = await r.nodeStatusRows([key]);
  if (!found) throw new ApiError(404, `Nó "${ref}" não encontrado`);
  const node = { ...toNodeRef(found.node), status: found.status as "current" | "stale" };

  const asserting = await r.nodeScopeRows(key);
  const scopeKeys = [...new Set(asserting.map((a) => a.scopeKey))];
  const [sources, content] = scopeKeys.length > 0 ? await Promise.all([r.scopeSourceRows(scopeKeys), r.scopeContentRows(scopeKeys, key, SAMPLE)]) : [[], []];

  const scopes = scopeKeys.map((scopeKey) => {
    const others = content.filter((c) => c.scopeKey === scopeKey).map((c) => ({ type: c.type, count: c.count, sample: c.nodes.map(toNodeRef) }));
    return {
      scope: parseScope(scopeKey),
      sources: sources
        .filter((s) => s.scopeKey === scopeKey)
        .map((s) => {
          const a = asserting.find((x) => x.scopeKey === scopeKey && x.source === s.source);
          return { source: s.source, lastObservedAt: s.lastObservedAt, node: a?.node ?? false, relations: a?.relations ?? 0 };
        }),
      others,
      sameType: others.find((o) => o.type === node.type)?.count ?? 0,
    };
  });
  // Primeiro os escopos que não afirmam outro nó do mesmo tipo: os candidatos a aposentar quando o nó deixou de existir.
  scopes.sort((a, b) => Number(a.sameType > 0) - Number(b.sameType > 0));
  return { node, scopes };
}

/**
 * O que deixa de existir junto com o nó: as partes dele pelas relações de posse (o repositório, as APIs e os endpoints
 * delas, os tópicos em que ele publica, os datasets cuja estrutura define, os contratos), em profundidade, sem as que
 * outro dono vivo também afirma.
 */
export async function nodeParts(r: GraphReader, ref: string) {
  const { key } = await resolveRef(r, ref, NODE_TYPE_NAMES);
  const [found] = await r.nodeStatusRows([key]);
  if (!found) throw new ApiError(404, `Nó "${ref}" não encontrado`);
  const parts = await r.nodePartRows(key);
  return {
    node: { ...toNodeRef(found.node), status: found.status as "current" | "stale" },
    parts: parts.map((p) => ({ ...toNodeRef(p.node), via: p.via, of: p.of })),
  };
}
