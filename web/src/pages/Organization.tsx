import { useCallback, useMemo } from "react";
import { Autocomplete, Stack, TextField, Typography } from "@mui/material";
import { useGraphQuery } from "@/lib/queries";
import type { OrgNode, OrgStructure } from "@/lib/types";
import { displayName } from "@/lib/nodes";
import { useUrlParam } from "@/lib/nav";
import { flatten } from "@/lib/orgLayout";
import { filterOf, filterOptions, groupPath, levelFilters } from "@/lib/orgLevels";
import { QueryView } from "@/components/QueryView";
import { PageHeader } from "@/components/Section";
import { OrgChart } from "@/components/OrgChart";

/**
 * Conjunto de chaves na URL (`?recolhidos=a,b`), para o link mostrar o mesmo desenho: os grupos com os subgrupos
 * recolhidos (`recolhidos`) e os tipos de posse abertos nos cartões (`posses`).
 */
export function useUrlSet(param: "recolhidos" | "posses"): [Set<string>, (key: string) => void] {
  const [value, setValue] = useUrlParam(param);
  const collapsed = useMemo(() => new Set(value.split(",").filter(Boolean)), [value]);
  const toggle = useCallback(
    (key: string) => {
      const next = new Set(collapsed);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      setValue([...next].join(","));
    },
    [collapsed, setValue],
  );
  return [collapsed, toggle];
}

type Option = { key: string; label: string; kind: "pessoa" | "grupo" };

/** Estrutura organizacional em organograma: grupos, membros com papel e o que cada grupo possui (org_structure). */
export function Organization() {
  const query = useGraphQuery<OrgStructure>("org_structure", { depth: 5 });
  return (
    <>
      <PageHeader
        title="Organização"
        subtitle="Grupos, membros e o que cada grupo possui."
        info="Clique num grupo para ver os detalhes e as fontes de cada ligação."
      />
      <QueryView query={query}>
        {(data) => (
          <>
            {data.groups.length > 0 ? (
              <OrgView data={data} />
            ) : (
              <Typography variant="body2" color="text.secondary">
                Nenhum grupo afirmado.
              </Typography>
            )}
          </>
        )}
      </QueryView>
    </>
  );
}

function OrgView({ data }: { data: OrgStructure }) {
  const [root, setRoot] = useUrlParam("raiz");
  const [highlight, setHighlight] = useUrlParam("destaque");
  const [collapsed, toggle] = useUrlSet("recolhidos");
  const [expanded, expand] = useUrlSet("posses");

  const all = useMemo(() => flatten(data.groups), [data.groups]);
  const path = useMemo(() => (root ? groupPath(data.groups, root) : []), [data.groups, root]);
  const roots = useMemo(() => (path.length > 0 ? [path[path.length - 1]] : data.groups), [data.groups, path]);
  const options = useMemo(() => {
    const people = new Map<string, string>();
    for (const g of all) for (const m of g.members) people.set(m.node.key, displayName(m.node));
    const out: Option[] = [
      ...[...people].map(([key, label]) => ({ key, label, kind: "pessoa" as const })),
      ...all.map((g) => ({ key: g.key, label: groupName(g), kind: "grupo" as const })),
    ];
    return out.sort((a, b) => a.kind.localeCompare(b.kind) || a.label.localeCompare(b.label, "pt-BR"));
  }, [all]);
  const selected = options.find((o) => o.key === highlight) ?? null;

  return (
    <>
      <Stack direction="row" spacing={1} useFlexGap sx={{ flexWrap: "wrap", alignItems: "center", mb: 1.5 }}>
        <LevelFilters data={data} all={all} path={path} onChange={setRoot} />
        <Autocomplete<Option>
          size="small"
          sx={{ width: { xs: "100%", md: 280 }, ml: { md: "auto" } }}
          options={options}
          value={selected}
          groupBy={(o) => (o.kind === "pessoa" ? "Pessoas" : "Grupos")}
          getOptionLabel={(o) => o.label}
          isOptionEqualToValue={(a, b) => a.key === b.key}
          onChange={(_, o) => setHighlight(o?.key ?? "")}
          renderInput={(params) => <TextField {...params} label="Destacar pessoa ou grupo" />}
        />
      </Stack>
      <OrgChart roots={roots} levels={data.levels} everyone={data.groups} collapsed={collapsed} onToggle={toggle} expanded={expanded} onExpand={expand} highlight={highlight || undefined} height="calc(100vh - 240px)" />
    </>
  );
}

const groupName = (g: OrgNode) => displayName({ key: g.key, name: g.props.name as string | undefined });

/**
 * Um filtro por nível da organização, com o nome que a carga dá ao nível (OrgLevel); os grupos sem nível ficam em
 * "Grupo". Escolher num nível restringe os de baixo, e o organograma abre no grupo mais baixo escolhido (`?raiz=`):
 * os de cima saem da árvore. Limpar um nível volta ao grupo de cima dele.
 */
function LevelFilters({ data, all, path, onChange }: { data: OrgStructure; all: OrgNode[]; path: OrgNode[]; onChange: (key: string) => void }) {
  const filters = useMemo(() => levelFilters(all, data.levels), [all, data.levels]);
  return (
    <>
      {filters.map((f) => {
        const options = filterOptions(all, f, path, filters);
        const at = path.findIndex((g) => filterOf(g) === f.key);
        const value = at >= 0 ? path[at] : null;
        return (
          <Autocomplete<OrgNode>
            key={f.key || "sem-nivel"}
            size="small"
            sx={{ flex: "1 1 170px", maxWidth: 280 }}
            options={options}
            value={value}
            disabled={options.length === 0 && !value}
            isOptionEqualToValue={(a, b) => a.key === b.key}
            getOptionLabel={groupName}
            onChange={(_, v) => onChange(v?.key ?? path[at - 1]?.key ?? "")}
            renderInput={(params) => <TextField {...params} label={f.label} title={value ? groupName(value) : undefined} />}
          />
        );
      })}
    </>
  );
}
