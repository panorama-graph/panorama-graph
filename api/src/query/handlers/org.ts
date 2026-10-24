import type { Edge, Fact } from "../facts";
import type { GraphReader } from "../reader";
import { resolveRef } from "../resolveRef";
import { resolveView, type Vis } from "../view";
import { coverage, edgesOf, MAX_DEPTH, MAX_LIST, nodeViews, type NodeView, type StaleOpt } from "./shared";

/**
 * `parentFacts`: as afirmações de que o grupo faz parte do pai (PART_OF); não vem na raiz. `level`: o nível do grupo
 * na estrutura (AT_LEVEL), um por fonte que o afirma.
 */
export type OrgNode = NodeView & {
  parentFacts?: Fact[];
  level: Edge[];
  members: Edge[];
  owns: Edge[];
  groups: OrgNode[];
  moreGroups?: string[];
};

/**
 * Árvore de grupos (PART_OF entre grupos), com o nível de cada um, os membros e o que possui. Sem grupo: parte das
 * raízes. `levels` são os níveis citados pelos grupos da resposta, em ordem.
 */
export async function orgStructure(r: GraphReader, opts: { group?: string; depth?: number } & StaleOpt = {}) {
  const depth = Math.min(Math.max(opts.depth ?? 2, 0), MAX_DEPTH);
  const s = await resolveView(r, opts);
  const roots = opts.group ? [(await resolveRef(r, opts.group, ["Group"])).key] : await r.rootGroups(s, MAX_LIST);
  const groups = await orgLevel(r, roots, depth, s, new Set());
  // Os níveis citados pelos grupos da resposta, de cima para baixo: nome, posição e se são times.
  const levelKeys = new Set<string>();
  const collect = (gs: OrgNode[]): void => gs.forEach((g) => (g.level.forEach((e) => levelKeys.add(e.node.key)), collect(g.groups)));
  collect(groups);
  const levels = (await nodeViews(r, [...levelKeys], s)).sort(
    (a, b) => ((a.props.order as number | undefined) ?? Infinity) - ((b.props.order as number | undefined) ?? Infinity) || a.key.localeCompare(b.key),
  );
  return { depth, levels, groups, ...(groups.length === 0 ? { coverage: await coverage(r, "org") } : {}) };
}

async function orgLevel(
  r: GraphReader,
  keys: string[],
  depth: number,
  s: Vis,
  seen: Set<string>,
  parentFacts: Map<string, Fact[]> = new Map(),
): Promise<OrgNode[]> {
  const fresh = keys.filter((k) => !seen.has(k));
  fresh.forEach((k) => seen.add(k));
  if (fresh.length === 0) return [];
  const [views, levels, members, owns, children] = await Promise.all([
    nodeViews(r, fresh, s),
    edgesOf(r, fresh, "AT_LEVEL", "out", s),
    edgesOf(r, fresh, "MEMBER_OF", "in", s),
    edgesOf(r, fresh, "OWNED_BY", "in", s),
    edgesOf(r, fresh, "PART_OF", "in", s),
  ]);
  const out: OrgNode[] = [];
  for (const v of views) {
    const sub = (children.get(v.key) ?? []).filter((e) => e.node.type === "Group");
    const facts = parentFacts.get(v.key);
    out.push({
      ...v,
      ...(facts ? { parentFacts: facts } : {}),
      level: levels.get(v.key) ?? [],
      members: members.get(v.key) ?? [],
      owns: owns.get(v.key) ?? [],
      groups: depth > 0 ? await orgLevel(r, sub.map((e) => e.node.key), depth - 1, s, seen, new Map(sub.map((e) => [e.node.key, e.facts]))) : [],
      ...(depth === 0 && sub.length > 0 ? { moreGroups: sub.map((e) => e.node.key) } : {}),
    });
  }
  return out;
}

/**
 * Pessoas com os grupos de que fazem parte (MEMBER_OF, com papel e `lead` em cada afirmação), em ordem de nome.
 * `group` deixa só os membros diretos do grupo; `text` filtra pelo nome ou pela chave.
 */
export async function peopleList(r: GraphReader, opts: { group?: string; text?: string; limit?: number } & StaleOpt = {}) {
  const text = (opts.text ?? "").trim().toLowerCase();
  const limit = Math.min(Math.max(opts.limit ?? 200, 1), MAX_LIST);
  const s = await resolveView(r, opts);
  const group = opts.group ? (await resolveRef(r, opts.group, ["Group"])).key : null;
  const all = await r.peopleKeys({ text, group }, s, limit + 1);
  const page = all.slice(0, limit);
  const [views, memberships] = await Promise.all([nodeViews(r, page, s), edgesOf(r, page, "MEMBER_OF", "out", s)]);
  const byKey = new Map(views.map((v) => [v.key, v]));
  const people = page.map((k) => ({ ...byKey.get(k)!, memberships: memberships.get(k) ?? [] }));
  return {
    count: people.length,
    truncated: all.length > limit,
    people,
    ...(people.length === 0 ? { coverage: await coverage(r, "org") } : {}),
  };
}
