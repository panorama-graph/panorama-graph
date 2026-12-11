import { describe, expect, test } from "vitest";
import { filterOptions, groupPath, levelFilters, levelOf, levelStyles } from "../src/lib/orgLevels";
import type { NodeView, OrgNode } from "../src/lib/types";

const level = (key: string, props: Record<string, unknown>): NodeView => ({ key, type: "OrgLevel", status: "current", props, referenced: false, aliases: [], facts: [] });
const group = (levelKey?: string): OrgNode => ({
  key: "group:g",
  type: "Group",
  status: "current",
  props: {},
  referenced: false,
  aliases: [],
  facts: [],
  level: levelKey ? [{ type: "AT_LEVEL", node: { key: levelKey, type: "OrgLevel" }, direction: "out", facts: [] }] : [],
  members: [],
  owns: [],
  groups: [],
});

describe("níveis do organograma", () => {
  const styles = levelStyles([
    level("level:diretoria", { name: "Diretoria", order: 1 }),
    level("level:superintendencia", { name: "Superintendência", order: 2 }),
    level("level:tribo", { name: "Tribo", order: 3 }),
    level("level:chapter", { name: "Chapter", order: 3 }),
    level("level:time", { name: "Time", order: 4, team: true }),
  ]);

  test("cada posição tem a sua cor; o nível lateral repete a do vizinho; o time tem cor própria", () => {
    const color = (k: string) => styles.get(k)!.color;
    expect(new Set(["level:diretoria", "level:superintendencia", "level:tribo", "level:time"].map(color)).size).toBe(4);
    expect(color("level:chapter")).toBe(color("level:tribo"));
    expect(styles.get("level:time")).toMatchObject({ label: "Time", team: true });
    expect(levelStyles([level("level:squad", { name: "Squad", order: 2, team: true })]).get("level:squad")!.color).toBe(color("level:time"));
  });

  test("o grupo leva o rótulo do nível; sem nível, é só grupo", () => {
    expect(levelOf(group("level:tribo"), styles).label).toBe("Tribo");
    expect(levelOf(group(), styles)).toMatchObject({ label: "Grupo", team: false });
    expect(levelOf(group("level:desconhecido"), styles).label).toBe("Grupo");
  });

  test("nível sem nome usa o identificador; sem posição, a cor neutra", () => {
    const s = levelStyles([level("level:area", {})]);
    expect(s.get("level:area")!.label).toBe("area");
    expect(s.get("level:area")!.color).toBe(levelOf(group(), s).color);
  });
});

describe("filtro por nível", () => {
  const levels = [
    level("level:diretoria", { name: "Diretoria", order: 1 }),
    level("level:superintendencia", { name: "Superintendência", order: 2 }),
    level("level:chapter", { name: "Chapter", order: 3 }),
    level("level:tribo", { name: "Tribo", order: 3 }),
    level("level:time", { name: "Time", order: 4, team: true }),
  ];
  const g = (key: string, levelKey: string | undefined, groups: OrgNode[] = []): OrgNode => ({ ...group(levelKey), key, props: { name: key.replace("group:", "") }, groups });
  const timeA = g("group:time-a", "level:time"), timeB = g("group:time-b", "level:time"), timeC = g("group:time-c", "level:time");
  const triboA = g("group:tribo-a", "level:tribo", [timeA, timeB]);
  const triboC = g("group:tribo-c", "level:tribo", [timeC]);
  const chapter = g("group:chapter", "level:chapter");
  const supA = g("group:sup-a", "level:superintendencia", [triboA]);
  const supC = g("group:sup-c", "level:superintendencia", [triboC]);
  const dirX = g("group:dir-x", "level:diretoria", [supA, chapter]);
  const dirY = g("group:dir-y", "level:diretoria", [supC]);
  const roots = [dirX, dirY];
  const all = [dirX, supA, triboA, timeA, timeB, chapter, dirY, supC, triboC, timeC];
  const filters = levelFilters(all, levels);
  const by = (label: string) => filters.find((f) => f.label === label)!;
  const keys = (gs: OrgNode[]) => gs.map((x) => x.key);

  test("um filtro por nível citado, de cima para baixo; o lateral com mais grupos vem antes", () => {
    expect(filters.map((f) => f.label)).toEqual(["Diretoria", "Superintendência", "Tribo", "Chapter", "Time"]);
    expect(levelFilters([g("group:solto", undefined), timeA], levels).map((f) => f.label)).toEqual(["Time", "Grupo"]);
  });

  test("o caminho vai do topo ao grupo; fora da árvore, vazio", () => {
    expect(keys(groupPath(roots, "group:time-b"))).toEqual(["group:dir-x", "group:sup-a", "group:tribo-a", "group:time-b"]);
    expect(groupPath(roots, "group:nenhum")).toEqual([]);
  });

  test("escolher num nível restringe os de baixo; os de cima continuam com todas as opções", () => {
    const path = groupPath(roots, "group:sup-a");
    expect(keys(filterOptions(all, by("Diretoria"), path, filters))).toEqual(["group:dir-x", "group:dir-y"]);
    expect(keys(filterOptions(all, by("Superintendência"), path, filters))).toEqual(["group:sup-a"]);
    expect(keys(filterOptions(all, by("Tribo"), path, filters))).toEqual(["group:tribo-a"]);
    expect(keys(filterOptions(all, by("Time"), path, filters))).toEqual(["group:time-a", "group:time-b"]);
    expect(keys(filterOptions(all, by("Time"), [], filters))).toEqual(["group:time-a", "group:time-b", "group:time-c"]);
  });

  test("um grupo fora da ordem dos níveis não esconde os irmãos: o chapter direto na diretoria", () => {
    const path = groupPath(roots, "group:chapter");
    expect(keys(filterOptions(all, by("Superintendência"), path, filters))).toEqual(["group:sup-a"]);
    expect(filterOptions(all, by("Time"), path, filters)).toEqual([]);
  });
});
