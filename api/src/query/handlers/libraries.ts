import type { Edge } from "../facts";
import { libraryUse, versionsInUse } from "../libraries";
import type { GraphReader } from "../reader";
import { resolveRef } from "../resolveRef";
import { parseRange, satisfies } from "../versions";
import { resolveView, stampVersions } from "../view";
import { coverage, edges, edgesOf, environmentOf, nodeView, type StaleOpt } from "./shared";

/**
 * Quem depende da biblioteca e em que versão. Com um componente, vale para os pacotes que ele gera (`packages`),
 * e cada uso diz o pacote (`library`); com uma biblioteca, `producedBy` diz de que componente ela sai. `versionRange` filtra as afirmações (ex.: "<3.2.0"); `direct`
 * fica só com quem a usa diretamente (true) ou só com quem a recebe por outra (false). `versions` resume as
 * versões em uso, com os componentes de cada uma.
 */
export async function libraryUsage(r: GraphReader, ref: string, opts: { versionRange?: string; direct?: boolean } & StaleOpt = {}) {
  const s = await resolveView(r, opts);
  const range = opts.versionRange ? parseRange(opts.versionRange) : null;
  const { key, type } = await resolveRef(r, ref, ["Library", "Component"]);
  // Um componente vale pelos pacotes que o build dele gera (PRODUCES): os usos de todos, cada um com o pacote.
  const component = type === "Component";
  const [library, produced] = await Promise.all([nodeView(r, key, s), edges(r, key, "PRODUCES", component ? "out" : "in", s)]);
  const packages = component ? produced.map((e) => e.node.key) : [key];
  const byPackage = await edgesOf(r, packages, "DEPENDS_ON", "in", s);
  const users: (Edge & { library?: string })[] = packages
    .flatMap((p) => (byPackage.get(p) ?? []).map((e): Edge & { library?: string } => (component ? { ...e, library: p } : e)))
    .sort((a, b) => a.node.key.localeCompare(b.node.key) || (a.library ?? "").localeCompare(b.library ?? ""));
  const inRange = range
    ? users
        .map((e) => ({
          ...e,
          facts: e.facts.filter((f) => {
            const v = f.props?.version;
            return typeof v === "string" && satisfies(v, range);
          }),
        }))
        .filter((e) => e.facts.length > 0)
    : users;
  const uses = inRange.map(libraryUse).filter((u) => opts.direct === undefined || u.direct === opts.direct);
  return stampVersions(
    {
      ...environmentOf(s),
      library,
      packages: component ? produced : undefined,
      producedBy: !component && produced.length ? produced : undefined,
      ...(opts.versionRange ? { versionRange: opts.versionRange } : {}),
      ...(opts.direct !== undefined ? { direct: opts.direct } : {}),
      versions: versionsInUse(uses),
      users: uses,
    },
    s,
  );
}

/**
 * As bibliotecas de um componente: por padrão só as diretas; `transitive` traz também as que chegam por outra
 * (com `via`, as diretas que as trazem). `unused` fica só com as declaradas que o código não usa.
 */
export async function componentLibraries(r: GraphReader, ref: string, opts: { transitive?: boolean; unused?: boolean } & StaleOpt = {}) {
  const s = await resolveView(r, opts);
  const { key } = await resolveRef(r, ref, ["Component"]);
  const [component, all] = await Promise.all([nodeView(r, key, s), edges(r, key, "DEPENDS_ON", "out", s)]);
  const uses = all.map(libraryUse).sort((a, b) => a.node.key.localeCompare(b.node.key));
  const libraries = uses.filter((u) => (opts.transitive || u.direct) && (!opts.unused || u.unused));
  return stampVersions(
    {
      ...environmentOf(s),
      component,
      counts: {
        direct: uses.filter((u) => u.direct).length,
        transitive: uses.filter((u) => !u.direct).length,
        unused: uses.filter((u) => u.unused).length,
      },
      libraries,
      ...(all.length === 0 ? { coverage: await coverage(r, "libraries") } : {}),
    },
    s,
  );
}
