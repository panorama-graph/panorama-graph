import type { ManagedTransaction } from "neo4j-driver";

/**
 * Relações de posse: a ponta de chegada é parte da de saída (o repositório do componente, a API que ele oferece, os
 * endpoints da API, o tópico em que ele publica, o dataset cuja estrutura ele define, o contrato que especifica a API).
 * Quando o dono deixa de existir, a parte vai junto, a menos que outro dono vivo também a afirme.
 */
export const PART_RELATIONS = ["HOSTED_IN", "PROVIDES", "HAS_ENDPOINT", "PUBLISHES", "OWNS_DATA", "SPECIFIED_BY"] as const;

export type PartRow = { node: Record<string, unknown>; via: string; of: string };

/** Afirmação vigente da linha principal, sem as rejeitadas. */
const live = (r: string) => `${r}.status = 'current' AND ${r}.revision IS NULL AND ${r}.rejectedBy IS NULL`;

/**
 * As partes do nó, em profundidade (as do componente, e as das partes dele): cada uma com a relação de posse (`via`)
 * e o dono (`of`). Uma parte que outro dono, fora dos que deixam de existir, também afirma não entra.
 */
export async function partsOf(tx: ManagedTransaction, key: string): Promise<PartRow[]> {
  const retiring = new Set([key]);
  const parts: PartRow[] = [];
  let frontier = [key];
  while (frontier.length > 0) {
    const res = await tx.run(
      `MATCH (n:Node)-[r]->(p:Node)
       WHERE n.key IN $frontier AND type(r) IN $rels AND ${live("r")} AND coalesce(p.status, 'current') = 'current'
         AND NOT p.key IN $retiring
         AND NOT exists {
           MATCH (o:Node)-[r2]->(p) WHERE type(r2) = type(r) AND NOT o.key IN $retiring AND ${live("r2")}
         }
       WITH p, min(type(r)) AS via, min(n.key) AS of
       RETURN {key: p.key, type: p.type, name: p.name, kind: p.kind, criticality: p.criticality, version: p.version} AS node, via, of
       ORDER BY p.type, p.key`,
      { frontier, rels: PART_RELATIONS, retiring: [...retiring] },
    );
    frontier = [];
    for (const r of res.records) {
      const row = r.toObject() as PartRow;
      const k = row.node.key as string;
      if (retiring.has(k)) continue;
      retiring.add(k);
      parts.push(row);
      frontier.push(k);
    }
  }
  return parts;
}
