import type { GraphReader } from "../reader";
import { resolveRef } from "../resolveRef";
import { resolveView, stampVersions } from "../view";
import { edges, environmentOf, nodeView, type StaleOpt } from "./shared";

/** Dataset com o componente dono da estrutura (OWNS_DATA), quem lê (READS) e quem escreve (WRITES). */
export async function datasetGet(r: GraphReader, ref: string, opts: StaleOpt = {}) {
  const s = await resolveView(r, opts);
  const { key } = await resolveRef(r, ref, ["Dataset"]);
  const [dataset, owners, readers, writers] = await Promise.all([
    nodeView(r, key, s),
    edges(r, key, "OWNS_DATA", "in", s),
    edges(r, key, "READS", "in", s),
    edges(r, key, "WRITES", "in", s),
  ]);
  return stampVersions({ ...environmentOf(s), dataset, owners, readers, writers }, s);
}
