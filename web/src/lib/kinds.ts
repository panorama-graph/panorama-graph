import { NODE_TYPES } from "@panorama-graph/sdk";

/** Os tipos e as criticidades de componente são os do modelo que o SDK publica: nenhuma lista fixa no console. */
const props = NODE_TYPES.Component.props;

export const COMPONENT_KINDS: readonly string[] = props.kind.enum;
export const CRITICALITIES: readonly string[] = props.criticality.enum;

/** Nomes que o modelo trocou: um link antigo (`?tipo=frontend`, `?camadas=bff`) abre com o nome atual. */
const RENAMED: Record<string, string> = { frontend: "web", bff: "service" };

export const currentKind = (kind: string): string => RENAMED[kind] ?? kind;
