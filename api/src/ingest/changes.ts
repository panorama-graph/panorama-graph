import { relationSpec, type FactState, type NodeType, type RelationType } from "../model/model";

type Identifier = string | number | boolean;

/**
 * O que uma carga mudou numa afirmação, comparado ao retrato anterior da mesma fonte e escopo: `created`, a fonte
 * passou a afirmar; `updated`, continua afirmando com outra evidência, outras propriedades ou outro estado (ou voltou
 * a afirmar o que tinha virado stale); `stale`, deixou de afirmar. O que ficou igual não entra.
 */
export type FactChange = {
  change: "created" | "updated" | "stale";
  /** A afirmação de existência de um nó. */
  node?: { key: string; type: NodeType };
  /** A afirmação de uma relação, com as propriedades de identidade quando o tipo tem. */
  relation?: { type: RelationType; from: string; to: string; identity?: Record<string, Identifier> };
  /** Estado da afirmação: o da carga; no stale, o que ela tinha. */
  state: FactState;
  evidence: string;
  props?: Record<string, unknown>;
  /** No updated: o valor de antes de cada coisa que mudou. `status: stale`: a afirmação tinha saído do retrato. */
  before?: { evidence?: string; state?: FactState; status?: "stale"; props?: Record<string, unknown> };
};

/** As propriedades da relação que o modelo conhece, sem as vazias. */
export function relationProps(type: RelationType, all: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.keys(relationSpec(type).props).filter((p) => all[p] != null).map((p) => [p, all[p]]));
}

/** As propriedades de identidade da relação, sem as vazias; `undefined` quando não há nenhuma. */
export function relationIdentityOf(type: RelationType, all: Record<string, unknown>): Record<string, Identifier> | undefined {
  const entries = relationSpec(type).identityProps.filter((p) => all[p] != null).map((p) => [p, all[p] as Identifier]);
  return entries.length > 0 ? Object.fromEntries(entries) : undefined;
}

const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

/** O que era diferente antes da carga, entre as propriedades `names`; `undefined` quando nada mudou. */
export function changedBefore(
  prev: { evidence: unknown; state: unknown; status: unknown; props: Record<string, unknown> },
  next: { evidence: string; state: FactState; props: Record<string, unknown> },
  names: Iterable<string>,
): FactChange["before"] {
  const before: NonNullable<FactChange["before"]> = {};
  if (prev.evidence !== next.evidence) before.evidence = prev.evidence as string;
  if ((prev.state ?? "observed") !== next.state) before.state = (prev.state ?? "observed") as FactState;
  if (prev.status === "stale") before.status = "stale";
  const props = [...names].filter((n) => !same(prev.props[n], next.props[n]));
  if (props.length > 0) before.props = Object.fromEntries(props.map((n) => [n, prev.props[n] ?? null]));
  return Object.keys(before).length > 0 ? before : undefined;
}

/** Só põe `props` quando há alguma. */
export const withProps = (props: Record<string, unknown>) => (Object.keys(props).length > 0 ? { props } : {});
