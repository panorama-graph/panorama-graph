import { canonicalScope } from "../ingest/payload";
import type { GraphReader } from "./reader";
import { resolveRef } from "./resolveRef";

/** Uma implantação de um componente no ambiente do recorte: a versão (rótulo) e o commit em execução. */
export type Deployed = { version: string; commit: string };

/**
 * O retrato que uma consulta enxerga. Sem ambiente, a linha principal: as afirmações dos retratos congelados ficam
 * de fora. Com ambiente, para cada componente implantado nele cujo commit tem retrato congelado, valem as afirmações
 * desse retrato (`shown`) no lugar das da linha principal das mesmas fontes (`hidden`). O resto (organização,
 * infraestrutura, componentes sem retrato congelado) segue a linha principal.
 * `shown` e `hidden` guardam `source|scopeKey`.
 */
export type Vis = {
  includeStale: boolean;
  environment: string | null;
  shown: string[];
  hidden: string[];
  /** Componente → implantações no ambiente do recorte (mais de uma no canário). */
  deployed: Map<string, Deployed[]>;
  /** Componentes cujo retrato congelado da versão implantada está no recorte. */
  frozenOf: Set<string>;
};

export type ViewOpt = { includeStale?: boolean; environment?: string };

export function lineView(includeStale = false): Vis {
  return { includeStale, environment: null, shown: [], hidden: [], deployed: new Map(), frozenOf: new Set() };
}

/**
 * Se uma afirmação (relação ou Claim) vale no retrato da consulta: da linha principal, desde que o recorte não a troque
 * por um retrato congelado; congelada, só a do commit implantado no ambiente do recorte. A vigência (current, ou stale
 * sob pedido) é à parte. Toda implementação do `GraphReader` aplica esta regra (no Neo4j, `live` em `neo4j/cypher.ts`).
 */
export function visible(raw: Record<string, unknown>, vis: Vis): boolean {
  const id = `${raw.source}|${raw.scopeKey}`;
  return raw.revision == null ? !vis.hidden.includes(id) : vis.shown.includes(id);
}

/** Monta o retrato da consulta. Com ambiente, lê as implantações current dele e os retratos congelados existentes. */
export async function resolveView(r: GraphReader, opts: ViewOpt = {}): Promise<Vis> {
  const vis = lineView(!!opts.includeStale);
  if (!opts.environment) return vis;
  vis.environment = (await resolveRef(r, opts.environment, ["Environment"])).key;

  for (const d of await r.deploymentsIn(vis.environment)) {
    vis.deployed.set(d.component, [...(vis.deployed.get(d.component) ?? []), { version: d.version, commit: d.commit }]);
  }
  const pairs = [...vis.deployed].flatMap(([component, ds]) => ds.map((d) => ({ component, commit: d.commit })));
  if (pairs.length === 0) return vis;

  for (const { source, scopeKey, component } of await r.frozenScopes(pairs)) {
    vis.frozenOf.add(component);
    const { commit: _, ...line } = JSON.parse(scopeKey) as Record<string, string>;
    vis.shown.push(`${source}|${scopeKey}`);
    vis.hidden.push(`${source}|${canonicalScope(line)}`);
  }
  return vis;
}

/** Rótulo da versão implantada de um componente no recorte (mais de uma, no canário, separadas por vírgula). */
export function deployedVersion(vis: Vis, component: string): string | undefined {
  const ds = vis.deployed.get(component);
  return ds && ds.length > 0 ? [...new Set(ds.map((d) => d.version))].join(", ") : undefined;
}

/**
 * No recorte de um ambiente, carimba a versão implantada em toda ponta ou nó de componente da resposta
 * (`{ key, type: "Component" }`). Fora do recorte, devolve o resultado como veio.
 */
export function stampVersions<T>(value: T, vis: Vis): T {
  if (!vis.environment || vis.deployed.size === 0) return value;
  const walk = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(walk);
    if (!v || typeof v !== "object") return v;
    const o = Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x)]));
    if (o.type === "Component" && typeof o.key === "string") {
      const version = deployedVersion(vis, o.key);
      if (version) o.version = version;
    }
    return o;
  };
  return walk(value) as T;
}
