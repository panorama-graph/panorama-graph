import type { CurationRequest } from "@panorama-graph/sdk";
import type { Fact, LoadChange, LoadGet } from "./types";
import type { ChangeMark, GraphEdge, GraphNode } from "./graphLayout";
import { displayName, relationLabel, typeLabel, typeOfKey } from "./nodes";

/** Rótulo de cada tipo de mudança, como a tela fala. */
export const CHANGE_LABELS: Record<ChangeMark, { one: string; group: string }> = {
  created: { one: "entrou", group: "Entraram" },
  updated: { one: "mudou", group: "Mudaram" },
  stale: { one: "saiu", group: "Saíram" },
};

/** Identifica a mudança na lista: o nó, ou a relação com a identidade. */
export function changeId(c: LoadChange): string {
  if (c.node) return `node|${c.node.key}`;
  const r = c.relation!;
  return `rel|${r.from}|${r.type}|${r.to}|${JSON.stringify(r.identity ?? {})}`;
}

/** O fato sobre o qual a curadoria decide: a existência do nó, ou a relação lógica. */
export function curationTarget(c: LoadChange): Omit<CurationRequest, "reason"> {
  if (c.node) return { node: c.node.key };
  const r = c.relation!;
  return { relation: { type: r.type, from: r.from, to: r.to, ...(r.identity ? { identity: r.identity } : {}) } };
}

/**
 * A mudança espera uma decisão: o fato inferido entrou ou mudou nesta carga, e ninguém o confirmou nem rejeitou. O
 * observado e o que saiu só aparecem.
 */
export const awaitsDecision = (c: LoadChange) => c.change !== "stale" && c.state === "inferred" && !c.decision;

/** A afirmação da mudança, como o painel de afirmações mostra: a da fonte da carga, com o retrato dela. */
export function changeFact(c: LoadChange, load: LoadGet["load"]): Fact {
  return {
    source: load.source,
    evidence: c.evidence,
    state: c.state,
    status: c.change === "stale" ? "stale" : "current",
    scope: load.scope,
    observedAt: load.observedAt,
    ...(c.props ? { props: c.props } : {}),
  };
}

/** Como a tela descreve o fato: "Tópico order-created" ou "orders-api → Publica order-created". */
export function changeTitle(c: LoadChange, names: Map<string, string>): string {
  const name = (key: string) => names.get(key) ?? displayName({ key });
  if (c.node) return `${typeLabel(c.node.type)} ${name(c.node.key)}`;
  const r = c.relation!;
  return `${name(r.from)} → ${relationLabel(r.type)} ${name(r.to)}`;
}

/** As formas do desenho que o grafo conhece; os demais tipos ficam na caixa, com o tipo na legenda. */
const SHAPED = new Set(["Component", "Topic", "Resource"]);

/**
 * O grafo da carga: os nós citados nas mudanças, marcados quando a afirmação de existência deles mudou, e as relações
 * que mudaram, numa seta por par de nós, com a cor da mudança e as afirmações no painel.
 */
export function loadGraph(data: LoadGet): { nodes: GraphNode[]; edges: GraphEdge[] } {
  const refs = new Map(data.nodes.map((n) => [n.key, n]));
  const marks = new Map(data.changes.filter((c) => c.node).map((c) => [c.node!.key, c.change]));
  const keys = new Set(data.changes.flatMap((c) => (c.node ? [c.node.key] : [c.relation!.from, c.relation!.to])));
  const nodes = [...keys].map((key): GraphNode => {
    const ref = refs.get(key);
    const type = ref?.type ?? typeOfKey(key);
    const mark = marks.get(key);
    return {
      key,
      name: ref ? displayName(ref) : displayName({ key }),
      ...(type && SHAPED.has(type) ? { type: type as GraphNode["type"] } : {}),
      ...(ref?.kind ? { kind: ref.kind } : {}),
      caption: [typeLabel(type), ref?.kind].filter(Boolean).join(" · "),
      // O nó que não existe mais, ou que nenhuma fonte afirma, fica esmaecido.
      ...(!ref || ref.status === "stale" ? { stale: true } : {}),
      ...(mark ? { mark } : {}),
    };
  });
  const names = new Map(nodes.map((n) => [n.key, n.name]));
  // As relações entre os mesmos dois nós viram uma seta só, com os tipos no rótulo e uma seção por relação no painel.
  const pairs = new Map<string, LoadChange[]>();
  for (const c of data.changes.filter((x) => x.relation)) {
    const k = `${c.relation!.from}|${c.relation!.to}`;
    pairs.set(k, [...(pairs.get(k) ?? []), c]);
  }
  const edges = [...pairs].map(([id, group]): GraphEdge => {
    const { from, to } = group[0].relation!;
    const marks = new Set(group.map((c) => c.change));
    return {
      id,
      from,
      to,
      via: [],
      label: [...new Set(group.map((c) => relationLabel(c.relation!.type)))].join(" · "),
      // Mudanças diferentes na mesma seta: vale a cor do "mudou".
      mark: marks.size === 1 ? group[0].change : "updated",
      facts: {
        title: `${names.get(from) ?? displayName({ key: from })} → ${names.get(to) ?? displayName({ key: to })}`,
        subtitle: "O que esta carga mudou entre os dois nós",
        sections: group.map((c) => ({
          label: `${relationLabel(c.relation!.type)} (${c.relation!.type}): ${CHANGE_LABELS[c.change].one}`,
          facts: [changeFact(c, data.load)],
        })),
      },
    };
  });
  return { nodes, edges };
}
