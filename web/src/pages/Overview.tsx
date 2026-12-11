import { useMemo, useState } from "react";
import { Alert, Autocomplete, Badge, Button, Collapse, Stack, TextField, ToggleButton, ToggleButtonGroup, Tooltip, Typography } from "@mui/material";
import { SlidersHorizontal } from "lucide-react";
import { useGraphQuery } from "@/lib/queries";
import type { DomainMap, Overview as OverviewT } from "@/lib/types";
import { overviewGraph } from "@/lib/graphLayout";
import { DIRECTIONS, domainFilters, filterOf, filterOptions, levelLabel, parseDirection, pathOf, type Direction } from "@/lib/domainMap";
import { displayName } from "@/lib/nodes";
import { useSetUrlParams, useUrlParam } from "@/lib/nav";
import { QueryView } from "@/components/QueryView";
import { PageHeader, Section } from "@/components/Section";
import { GraphView } from "@/components/GraphView";
import { GraphLayers, useLayers } from "@/components/GraphLayers";
import { NodePicker } from "@/components/NodePicker";
import { DomainMapView } from "@/components/DomainMapView";

type View = "dominios" | "componentes";

/**
 * A arquitetura numa tela. Abre no mapa de domínios (os domínios e quantas dependências há entre eles), que se
 * detalha entrando num domínio; a visão de componentes mostra o grafo das dependências, com as camadas de recursos.
 * Um filtro por nível de domínio, com o nome que a instância dá a cada nível; time e ambiente ficam em "Mais filtros".
 */
export function Overview() {
  const [domain, setDomain] = useUrlParam("dominio");
  const [team, setTeam] = useUrlParam("time");
  const [environment, setEnvironment] = useUrlParam("ambiente");
  const [viewParam, setView] = useUrlParam("visao");
  const [directionParam, setDirection] = useUrlParam("direcao");
  const setParams = useSetUrlParams();
  const [more, setMore] = useState(Boolean(team || environment));
  const direction = domain ? parseDirection(directionParam) : "";

  const map = useGraphQuery<DomainMap>("domain_map", { domain, team, environment });
  const hasDomains = (map.data?.domains.length ?? 0) > 0;
  const view: View = viewParam === "componentes" || (map.data && !hasDomains) ? "componentes" : "dominios";
  const overview = useGraphQuery<OverviewT>("architecture_overview", { domain, team, environment }, { enabled: view === "componentes" });
  const extra = [team, environment].filter(Boolean).length;

  // Trocar de domínio limpa a direção: ela vale para o recorte em que foi escolhida.
  const chooseDomain = (key: string) => setParams({ dominio: key, direcao: "" });

  return (
    <>
      <PageHeader
        title="Visão geral"
        subtitle="Os domínios, os componentes e o que eles usam."
        info="Em Domínios, cada bloco é um domínio e a seta diz quantos componentes de um dependem de componentes do outro (por API ou evento); clique num domínio para ver o que está dentro, e na seta para ver os pares. Em Componentes, o grafo das dependências, com as camadas de recursos. Com um ambiente, só os recursos dele, e cada componente na versão implantada ali."
        actions={
          <Stack direction="row" spacing={1} useFlexGap sx={{ flexWrap: "wrap", alignItems: "center" }}>
            {map.data && hasDomains && <DomainFilters map={map.data} domain={domain} onChange={chooseDomain} />}
            {map.data && !hasDomains && <NodePicker label="Domínio" types={["Domain"]} value={domain} onChange={chooseDomain} width={220} />}
            <Badge badgeContent={extra} color="primary" invisible={more || extra === 0}>
              <Button size="small" variant={more ? "contained" : "outlined"} startIcon={<SlidersHorizontal size={16} />} onClick={() => setMore(!more)} aria-expanded={more}>
                Mais filtros
              </Button>
            </Badge>
          </Stack>
        }
      />
      <Collapse in={more} unmountOnExit>
        <Stack direction="row" spacing={1} useFlexGap sx={{ flexWrap: "wrap", justifyContent: "flex-end", mb: 2 }}>
          <NodePicker label="Time" types={["Group"]} value={team} onChange={setTeam} width={240} />
          <NodePicker label="Ambiente" types={["Environment"]} value={environment} onChange={setEnvironment} width={180} />
        </Stack>
      </Collapse>

      <Stack direction="row" spacing={2} useFlexGap sx={{ flexWrap: "wrap", alignItems: "center", mb: 2 }}>
        <ToggleButtonGroup size="small" exclusive value={view} onChange={(_, v: View | null) => v && setView(v === "dominios" ? "" : v)} aria-label="Visão">
          <ToggleButton value="dominios" disabled={Boolean(map.data) && !hasDomains}>
            Domínios
          </ToggleButton>
          <ToggleButton value="componentes">Componentes</ToggleButton>
        </ToggleButtonGroup>
        <Tooltip title={domain ? "" : "Escolha um domínio para filtrar pela direção"}>
          <span>
            <ToggleButtonGroup size="small" exclusive value={direction} disabled={!domain} onChange={(_, v: Direction | null) => v !== null && setDirection(v)} aria-label="Direção">
              {DIRECTIONS.map((d) => (
                <ToggleButton key={d.id} value={d.id} title={d.hint}>
                  {d.label}
                </ToggleButton>
              ))}
            </ToggleButtonGroup>
          </span>
        </Tooltip>
      </Stack>

      {view === "dominios" ? (
        <QueryView query={map}>{(data) => <DomainSection data={data} direction={direction} onEnter={chooseDomain} />}</QueryView>
      ) : (
        <QueryView query={overview}>{(data) => <OverviewGraph data={data} direction={direction} />}</QueryView>
      )}
    </>
  );
}

/** Um filtro por nível de domínio, com o nome que a organização usa; escolher num nível restringe os de baixo. */
function DomainFilters({ map, domain, onChange }: { map: DomainMap; domain: string; onChange: (key: string) => void }) {
  const path = useMemo(() => (domain ? pathOf(map.domains, map.focus?.key ?? domain) : []), [map, domain]);
  const filters = useMemo(() => domainFilters(map), [map]);
  const byKey = useMemo(() => new Map(map.domains.map((d) => [d.key, d])), [map]);
  return (
    <>
      {filters.map((f) => {
        const options = filterOptions(map.domains, f, path, filters);
        const at = path.findIndex((k) => byKey.has(k) && filterOf(byKey.get(k)!) === f.key);
        const value = at >= 0 ? byKey.get(path[at])! : null;
        return (
          <Autocomplete
            key={f.key || "sem-nivel"}
            size="small"
            sx={{ width: 220 }}
            options={options}
            value={value}
            disabled={options.length === 0 && !value}
            isOptionEqualToValue={(a, b) => a.key === b.key}
            getOptionLabel={(o) => displayName(o)}
            onChange={(_, v) => onChange(v?.key ?? path[at - 1] ?? "")}
            renderInput={(params) => <TextField {...params} label={f.label} title={value ? displayName(value) : undefined} />}
          />
        );
      })}
    </>
  );
}

function DomainSection({ data, direction, onEnter }: { data: DomainMap; direction: Direction; onEnter: (key: string) => void }) {
  const inside = data.items.filter((i) => !i.outside);
  const focusLevel = data.focus ? levelLabel(data.levels, data.focus) : undefined;
  return (
    <Section
      title={data.focus ? `${focusLevel ?? "Domínio"} ${displayName(data.focus)}` : "Domínios"}
      count={inside.length}
      info="A seta vai de quem depende para quem é usado, e a espessura cresce com o número de dependências. Passe o mouse num bloco para destacar as setas dele. Blocos tracejados estão fora do recorte."
    >
      {inside.length === 0 && data.links.length === 0 ? (
        <Typography variant="body2" color="text.secondary">
          Nenhum componente afirmado neste recorte.
        </Typography>
      ) : (
        <DomainMapView map={data} direction={direction} onEnter={onEnter} />
      )}
    </Section>
  );
}

function OverviewGraph({ data, direction }: { data: OverviewT; direction: Direction }) {
  const [layers, toggle] = useLayers();
  const { nodes, edges, groups } = useMemo(() => overviewGraph(data, layers, direction), [data, layers, direction]);
  return (
    <Section title="Componentes e dependências" count={data.components.length}>
      {data.truncated && (
        <Alert severity="warning" sx={{ mb: 2 }}>
          Visão incompleta: há mais componentes do que os {data.components.length} mostrados. Filtre por domínio ou time para ver os que faltam.
        </Alert>
      )}
      <GraphLayers layers={layers} onToggle={toggle} />
      <GraphView nodes={nodes} edges={edges} groups={groups} height={Math.min(720, 160 + nodes.length * 50)} />
    </Section>
  );
}
