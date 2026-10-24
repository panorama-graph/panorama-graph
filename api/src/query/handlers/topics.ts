import { ApiError } from "../../errors";
import type { RelationType } from "../../model/model";
import type { Edge } from "../facts";
import { familyMembers, topicFamily } from "../families";
import type { Dir, GraphReader } from "../reader";
import { resolveRef } from "../resolveRef";
import { resolveView, stampVersions } from "../view";
import { edgesOf, environmentOf, nodeView, type StaleOpt } from "./shared";

/**
 * Tópico com quem publica, quem assina, o contrato e o broker, e as versões do mesmo tópico (`versions`: cada
 * versão é um tópico, com a versão no fim do nome). Com `allVersions`, ou pedido o nome sem a versão
 * (`product-created`) quando só existem as versionadas, as relações de todas as versões, cada uma com `topic` e
 * `version`; `topic` é então a versão mais nova.
 */
export async function topicGet(r: GraphReader, ref: string, opts: { allVersions?: boolean } & StaleOpt = {}) {
  const s = await resolveView(r, opts);
  let key: string;
  let all = !!opts.allVersions;
  try {
    key = (await resolveRef(r, ref, ["Topic"])).key;
  } catch (err) {
    const name = ref.replace(/^topic:/, "");
    const isFamilyName = !/[-.]v\d+$/i.test(name);
    if (!(err instanceof ApiError) || err.statusCode !== 404 || !isFamilyName) throw err;
    const members = await familyMembers(r, topicFamily(name), s);
    if (members.length === 0) throw err;
    key = members[members.length - 1].key;
    all = true;
  }
  const versions = await familyMembers(r, topicFamily(key.slice("topic:".length)), s, key);
  const keys = all ? versions.map((v) => v.key) : [key];
  const versionOf = new Map(versions.map((v) => [v.key, v.version]));
  const tagged = async (type: RelationType, dir: Dir): Promise<(Edge & { topic?: string; version?: string })[]> => {
    const byTopic = await edgesOf(r, keys, type, dir, s);
    if (!all) return byTopic.get(key) ?? [];
    return keys.flatMap((k) =>
      (byTopic.get(k) ?? []).map((e) => ({ ...e, topic: k, ...(versionOf.get(k) ? { version: versionOf.get(k) } : {}) })),
    );
  };
  const [topic, publishers, subscribers, contracts, hostedOn] = await Promise.all([
    nodeView(r, key, s),
    tagged("PUBLISHES", "in"),
    tagged("SUBSCRIBES", "in"),
    tagged("SPECIFIED_BY", "out"),
    tagged("HOSTED_ON", "out"),
  ]);
  return stampVersions({
    ...environmentOf(s),
    topic,
    versions,
    ...(all ? { allVersions: true as const } : {}),
    publishers,
    subscribers,
    contracts,
    hostedOn,
  }, s);
}
