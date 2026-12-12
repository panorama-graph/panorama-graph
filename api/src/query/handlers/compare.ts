import { ApiError } from "../../errors";
import type { RelationType } from "../../model/model";
import type { Edge, NodeRef } from "../facts";
import { libraryUse } from "../libraries";
import type { GraphReader } from "../reader";
import { resolveRef } from "../resolveRef";
import { deployedVersion, resolveView, type Vis } from "../view";
import { lineRevision, type LineRevision } from "./components";
import { edges, edgesOf, nodeViews } from "./shared";

/** Categorias comparadas pelo component_compare, cada uma de uma relação que sai do componente. */
const COMPARE_CATEGORIES = [
  "endpoints",
  "consumes",
  "calls",
  "publishes",
  "subscribes",
  "owns",
  "reads",
  "writes",
  "infrastructure",
  "resources",
  "libraries",
  "stack",
] as const;
type CompareCategory = (typeof COMPARE_CATEGORIES)[number];
type CompareItem = { node: NodeRef; value?: string };
export type CompareChanges = { added: NodeRef[]; removed: NodeRef[]; changed: { node: NodeRef; from?: string; to?: string }[] };

/**
 * O que mudou num componente entre dois retratos: `from` e `to` são ambientes (a versão implantada em cada um) ou,
 * omitidos, a linha principal. Por categoria (endpoints oferecidos, APIs consumidas, endpoints chamados, tópicos,
 * datasets, recursos, bibliotecas diretas e stack), o que entrou, o que saiu e o que mudou (versão; contrato, nos
 * endpoints). Um lado sem retrato da versão implantada é a linha principal, e `note` avisa.
 */
export async function componentCompare(r: GraphReader, ref: string, opts: { from?: string; to?: string } = {}) {
  if ((opts.from ?? null) === (opts.to ?? null)) {
    throw new ApiError(422, "from e to são o mesmo retrato: informe ao menos um ambiente diferente do outro lado");
  }
  const { key } = await resolveRef(r, ref, ["Component"]);
  const a = await resolveView(r, { environment: opts.from });
  const b = await resolveView(r, { environment: opts.to });
  const line = await lineRevision(r, key);
  const [pa, pb] = [await compareProfile(r, key, a), await compareProfile(r, key, b)];
  const changes: Record<string, CompareChanges> = {};
  let total = 0;
  for (const cat of COMPARE_CATEGORIES) {
    const d = diffItems(pa.get(cat) ?? new Map(), pb.get(cat) ?? new Map());
    total += d.added.length + d.removed.length + d.changed.length;
    if (d.added.length + d.removed.length + d.changed.length > 0) changes[cat] = d;
  }
  return { component: key, from: compareSide(a, key, line), to: compareSide(b, key, line), same: total === 0, changes };
}

const versionOf = (e: Edge) => e.facts.map((f) => f.props?.version).find((v) => typeof v === "string") as string | undefined;

/** O que o componente oferece, consome e usa num retrato, por categoria e chave, com o valor que pode mudar. */
async function compareProfile(r: GraphReader, key: string, vis: Vis): Promise<Map<CompareCategory, Map<string, CompareItem>>> {
  const out = new Map<CompareCategory, Map<string, CompareItem>>();
  const put = (cat: CompareCategory, items: CompareItem[]) => out.set(cat, new Map(items.map((i) => [i.node.key, i])));
  const rel = (type: RelationType) => edges(r, key, type, "out", vis);
  const plain = (es: Edge[]) => es.map((e) => ({ node: e.node }));
  const versioned = (es: Edge[]) => es.map((e) => ({ node: e.node, ...(versionOf(e) ? { value: versionOf(e) } : {}) }));

  const provides = await rel("PROVIDES");
  const endpoints = [...(await edgesOf(r, provides.map((e) => e.node.key), "HAS_ENDPOINT", "out", vis)).values()].flat();
  const contracts = new Map((await nodeViews(r, endpoints.map((e) => e.node.key), vis)).map((v) => [v.key, v.props.contract]));
  put(
    "endpoints",
    endpoints.map((e) => {
      const c = contracts.get(e.node.key);
      return { node: e.node, ...(typeof c === "string" ? { value: c } : {}) };
    }),
  );
  put("consumes", plain(await rel("CONSUMES")));
  put("calls", plain(await rel("CALLS")));
  put("publishes", plain(await rel("PUBLISHES")));
  put("subscribes", plain(await rel("SUBSCRIBES")));
  put("owns", plain(await rel("OWNS_DATA")));
  put("reads", plain(await rel("READS")));
  put("writes", plain(await rel("WRITES")));
  put("infrastructure", plain(await rel("USES_TECHNOLOGY")));
  put("resources", plain(await rel("USES_RESOURCE")));
  put(
    "libraries",
    (await rel("DEPENDS_ON")).map(libraryUse).filter((u) => u.direct).map((u) => ({ node: u.node, ...(u.version ? { value: u.version } : {}) })),
  );
  put("stack", versioned(await rel("BUILT_WITH")));
  return out;
}

function diffItems(a: Map<string, CompareItem>, b: Map<string, CompareItem>): CompareChanges {
  const byKey = (x: { key: string }, y: { key: string }) => x.key.localeCompare(y.key);
  const added = [...b.values()].filter((i) => !a.has(i.node.key)).map((i) => i.node).sort(byKey);
  const removed = [...a.values()].filter((i) => !b.has(i.node.key)).map((i) => i.node).sort(byKey);
  const changed = [...b.values()]
    .filter((i) => a.has(i.node.key) && (a.get(i.node.key)!.value ?? null) !== (i.value ?? null))
    .map((i) => {
      const from = a.get(i.node.key)!.value;
      // O contrato de um endpoint é grande: só se diz que mudou. Versões vêm com o antes e o depois.
      if (i.node.type === "Endpoint") return { node: i.node };
      return { node: i.node, ...(from ? { from } : {}), ...(i.value ? { to: i.value } : {}) };
    })
    .sort((x, y) => byKey(x.node, y.node));
  return { added, removed, changed };
}

/** Um lado da comparação: o ambiente e a versão nele, ou a linha principal. */
function compareSide(vis: Vis, component: string, line: LineRevision | null) {
  if (!vis.environment) return { line: true, ...(line ? { version: line.version, commit: line.commit } : {}) };
  const deployed = vis.deployed.get(component) ?? [];
  const frozen = vis.frozenOf.has(component);
  return {
    environment: vis.environment,
    ...(deployed.length > 0 ? { version: deployedVersion(vis, component), commit: deployed.map((d) => d.commit).join(", ") } : {}),
    frozen,
    ...(deployed.length === 0
      ? { note: "o componente não está implantado neste ambiente, segundo as fontes: este lado é a linha principal" }
      : !frozen
        ? { note: "o grafo não tem o retrato da versão implantada: este lado é a linha principal" }
        : {}),
  };
}
