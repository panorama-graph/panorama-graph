import { MenuItem, Stack, Table, TableBody, TableCell, TableHead, TableRow, TextField, Typography } from "@mui/material";
import { useGraphQuery } from "@/lib/queries";
import type { ComponentTypes, ComponentsList, NodesFind } from "@/lib/types";
import { useUrlParam } from "@/lib/nav";
import { displayName } from "@/lib/nodes";
import { QueryView } from "@/components/QueryView";
import { PageHeader, Section } from "@/components/Section";
import { NodePicker } from "@/components/NodePicker";
import { NodeLink } from "@/components/NodeLink";
import { FactsBadge } from "@/components/FactsBadge";
import { CriticalityChip } from "@/components/CriticalityChip";
import { COMPONENT_KINDS, currentKind } from "@/lib/kinds";
import { typeOptions } from "@/lib/componentTypes";

/**
 * Componentes com o dono, filtrados por domínio, time (com subgrupos), natureza (`kind`), tipo da organização (com os
 * tipos abaixo dele), canal e tecnologia (components_list). O filtro de tipo e o de canal só aparecem quando a
 * organização os carregou.
 */
export function Components() {
  const [domain, setDomain] = useUrlParam("dominio");
  const [team, setTeam] = useUrlParam("time");
  const [kindParam, setKind] = useUrlParam("tipo");
  const kind = currentKind(kindParam);
  const [type, setType] = useUrlParam("tipo-componente");
  const [channel, setChannel] = useUrlParam("canal");
  const [technology, setTechnology] = useUrlParam("tecnologia");

  const query = useGraphQuery<ComponentsList>("components_list", { domain, team, kind, type, channel, technology });
  const types = typeOptions(useGraphQuery<ComponentTypes>("component_types", {}).data?.types ?? []);
  const hasChannels = (useGraphQuery<NodesFind>("nodes_find", { types: ["Channel"], limit: 1 }).data?.nodes.length ?? 0) > 0;

  return (
    <>
      <PageHeader title="Componentes" subtitle="Cada componente com o tipo, a criticidade e o dono." />
      <Stack direction="row" spacing={1} useFlexGap sx={{ flexWrap: "wrap", mb: 2 }}>
        <NodePicker label="Domínio" types={["Domain"]} value={domain} onChange={setDomain} width={220} />
        <NodePicker label="Time" types={["Group"]} value={team} onChange={setTeam} width={240} />
        {(types.length > 0 || type) && (
          <TextField select size="small" label="Tipo" value={type} onChange={(e) => setType(e.target.value)} sx={{ width: 220 }}>
            <MenuItem value="">Todos</MenuItem>
            {types.map((t) => (
              <MenuItem key={t.key} value={t.key} sx={{ pl: 2 + t.depth * 2 }}>
                {t.label}
              </MenuItem>
            ))}
          </TextField>
        )}
        {(hasChannels || channel) && <NodePicker label="Canal" types={["Channel"]} value={channel} onChange={setChannel} width={200} />}
        <TextField select size="small" label="Natureza" value={kind} onChange={(e) => setKind(e.target.value)} sx={{ width: 150 }}>
          <MenuItem value="">Todos</MenuItem>
          {COMPONENT_KINDS.map((k) => (
            <MenuItem key={k} value={k}>
              {k}
            </MenuItem>
          ))}
        </TextField>
        <NodePicker label="Tecnologia" types={["Technology"]} value={technology} onChange={setTechnology} width={220} />
      </Stack>
      <QueryView query={query}>
        {(data) => (
          <Section title="Resultado" count={data.count}>
            {data.components.length === 0 ? (
              <Typography variant="body2" color="text.secondary">
                Nenhum componente com estes filtros.
              </Typography>
            ) : (
              <Table size="small">
                <TableHead>
                  <TableRow>
                    <TableCell>Componente</TableCell>
                    {types.length > 0 && <TableCell>Tipo</TableCell>}
                    <TableCell>Criticidade</TableCell>
                    <TableCell>Dono</TableCell>
                    <TableCell align="right">Fontes</TableCell>
                  </TableRow>
                </TableHead>
                <TableBody>
                  {data.components.map((c) => (
                    <TableRow key={c.key} hover>
                      <TableCell>
                        <NodeLink node={{ key: c.key, name: c.props.name as string, kind: c.props.kind as string }} stale={c.status === "stale"} />
                      </TableCell>
                      {types.length > 0 && (
                        <TableCell>
                          {c.types.map((t) => (
                            <Stack key={t.node.key} direction="row" spacing={1} sx={{ alignItems: "center" }}>
                              <NodeLink node={t.node} />
                              <FactsBadge facts={t.facts} title={`Tipo de ${displayName({ key: c.key, name: c.props.name as string })}`} subtitle={t.node.key} />
                            </Stack>
                          ))}
                        </TableCell>
                      )}
                      <TableCell>
                        <CriticalityChip value={c.props.criticality} />
                      </TableCell>
                      <TableCell>
                        <Stack spacing={0.5}>
                          {c.owners.map((o) => (
                            <Stack key={o.node.key} direction="row" spacing={1} sx={{ alignItems: "center" }}>
                              <NodeLink node={o.node} />
                              <FactsBadge facts={o.facts} title={`Dono de ${displayName({ key: c.key, name: c.props.name as string })}`} subtitle={o.node.key} />
                            </Stack>
                          ))}
                          {c.owners.length === 0 && (
                            <Typography variant="body2" color="text.secondary">
                              sem dono afirmado
                            </Typography>
                          )}
                        </Stack>
                      </TableCell>
                      <TableCell align="right">
                        {c.facts.length > 0 ? (
                          <FactsBadge facts={c.facts} title={displayName({ key: c.key, name: c.props.name as string })} subtitle="Afirmações de existência do componente" />
                        ) : (
                          <Typography variant="caption" color="text.secondary">
                            só referenciado
                          </Typography>
                        )}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            )}
            {data.truncated && (
              <Typography variant="caption" color="text.secondary">
                Lista cortada em {data.count}. Use os filtros.
              </Typography>
            )}
          </Section>
        )}
      </QueryView>
    </>
  );
}
