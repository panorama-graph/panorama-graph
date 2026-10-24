import { ApiError } from "../../errors";
import { relFact, toNodeRef, type Fact, type NodeRef } from "../facts";
import type { GraphReader } from "../reader";
import { resolveView, stampVersions } from "../view";
import { edgesOf, environmentOf, type StaleOpt } from "./shared";

/**
 * Por onde passa uma requisição: as rotas (ROUTES) de gateways e ingresses para o host. Com `path`,
 * fica a rota de prefixo mais longo que o casa. Traz o componente de destino e as APIs que ele oferece.
 */
export async function routeGet(r: GraphReader, host: string, opts: { path?: string } & StaleOpt = {}) {
  const s = await resolveView(r, opts);
  type Route = { entry: NodeRef; host: string; path: string | null; to: NodeRef; facts: Fact[] };
  const byId = new Map<string, Route>();
  for (const row of await r.routeRows(host.trim(), s)) {
    const entry = toNodeRef(row.entry);
    const to = toNodeRef(row.node);
    const path = (row.rel.path as string | undefined) ?? null;
    const id = JSON.stringify([entry.key, to.key, row.rel.host, path]);
    if (!byId.has(id)) byId.set(id, { entry, host: row.rel.host as string, path, to, facts: [] });
    byId.get(id)!.facts.push(relFact("ROUTES", row.rel));
  }

  let routes = [...byId.values()];
  if (opts.path !== undefined) {
    const matching = routes.filter((x) => pathMatches(x.path, opts.path!));
    const longest = Math.max(-1, ...matching.map((x) => (x.path ?? "").length));
    routes = matching.filter((x) => (x.path ?? "").length === longest);
  }
  if (routes.length === 0) {
    throw new ApiError(404, `Nenhuma rota para ${host}${opts.path ?? ""}`);
  }

  const provides = await edgesOf(r, [...new Set(routes.map((x) => x.to.key))], "PROVIDES", "out", s);
  return stampVersions({
    ...environmentOf(s),
    host,
    ...(opts.path !== undefined ? { path: opts.path } : {}),
    routes: routes.map((x) => ({ ...x, provides: provides.get(x.to.key) ?? [] })),
  }, s);
}

/** Um caminho de rota casa quando é prefixo do caminho pedido, em fronteira de segmento. Sem caminho casa tudo. */
function pathMatches(routePath: string | null, path: string): boolean {
  if (!routePath || routePath === "/") return true;
  const prefix = routePath.replace(/\/+$/, "");
  return path === prefix || path.startsWith(`${prefix}/`);
}
