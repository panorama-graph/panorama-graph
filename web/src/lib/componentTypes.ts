import type { ComponentTypeRow } from "./types";

/** Quem pode consumir os componentes de um tipo (`reach`), como a pessoa fala. */
export const REACH_LABEL: Record<string, string> = {
  external: "exposto para fora",
  domain: "consumido por outros domínios",
  internal: "interno ao domínio",
};

export const reachLabel = (reach: string | undefined) => (reach ? (REACH_LABEL[reach] ?? reach) : undefined);

/** Papel do componente no canal (`role` de COMPOSES). */
export const ROLE_LABEL: Record<string, string> = { base: "Base", module: "Módulo" };

/** Opção do filtro por tipo: o nome recuado pela profundidade na árvore, para a árvore aparecer na lista. */
export function typeOptions(types: ComponentTypeRow[]): { key: string; label: string; depth: number }[] {
  return types.map((t) => ({ key: t.key, label: t.name ?? t.key.slice(t.key.indexOf(":") + 1), depth: t.depth }));
}
