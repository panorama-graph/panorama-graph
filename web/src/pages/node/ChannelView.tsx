import { Chip, Stack, Table, TableBody, TableCell, TableHead, TableRow, Typography } from "@mui/material";
import { useGraphQuery } from "@/lib/queries";
import type { ChannelGet, Edge, Fact } from "@/lib/types";
import { displayName } from "@/lib/nodes";
import { QueryView } from "@/components/QueryView";
import { Section } from "@/components/Section";
import { EdgeList } from "@/components/EdgeList";
import { FactsBadge } from "@/components/FactsBadge";
import { NodeLink } from "@/components/NodeLink";
import { Coverage } from "@/components/Coverage";
import { ROLE_LABEL } from "@/lib/componentTypes";
import { NodeHeader, Relations, TabBar, nameOf, useTab } from "./common";

const TABS = [
  { id: "canal", label: "Canal" },
  { id: "relacoes", label: "Todas as relações" },
];

/**
 * Canal (channel_get): o tipo e o dono, os componentes que o compõem (a base primeiro, depois os módulos, cada um com
 * o dono) e os componentes por trás, de que os do canal dependem direto.
 */
export function ChannelView({ nodeKey }: { nodeKey: string }) {
  const [tab, setTab] = useTab(TABS.map((t) => t.id));
  const query = useGraphQuery<ChannelGet>("channel_get", { channel: nodeKey });
  return (
    <QueryView query={query} showQuery={tab === "canal"}>
      {(data) => {
        const name = nameOf(data.channel);
        const type = data.types[0];
        return (
          <>
            <NodeHeader node={data.channel} kindLabel={type ? displayName(type.node) : undefined} />
            <TabBar tabs={TABS} value={tab} onChange={setTab} />
            {tab === "canal" && (
              <>
                <Section title="Dono" count={data.owners.length}>
                  <EdgeList edges={data.owners} owner={name} empty="Nenhum dono afirmado." />
                </Section>
                <Section title="Componentes do canal" count={data.components.length}>
                  {data.components.length === 0 ? (
                    <>
                      <Typography variant="body2" color="text.secondary">
                        Nenhum componente afirmado neste canal.
                      </Typography>
                      <Coverage coverage={[data.coverage?.components]} />
                    </>
                  ) : (
                    <Table size="small">
                      <TableHead>
                        <TableRow>
                          <TableCell>Componente</TableCell>
                          <TableCell>Papel</TableCell>
                          <TableCell>Dono</TableCell>
                          <TableCell align="right">Fontes</TableCell>
                        </TableRow>
                      </TableHead>
                      <TableBody>
                        {data.components.map((c) => (
                          <TableRow key={c.node.key} hover>
                            <TableCell>
                              <NodeLink node={c.node} />
                            </TableCell>
                            <TableCell>{c.role ? <Chip size="small" variant="outlined" label={ROLE_LABEL[c.role] ?? c.role} /> : "—"}</TableCell>
                            <TableCell>
                              <Owners owners={c.owners} of={displayName(c.node)} />
                            </TableCell>
                            <TableCell align="right">
                              <FactsBadge facts={c.facts} title={`${displayName(c.node)} compõe ${name}`} />
                            </TableCell>
                          </TableRow>
                        ))}
                      </TableBody>
                    </Table>
                  )}
                </Section>
                <Section title="Por trás do canal" count={data.behind.length}>
                  <Typography variant="body2" color="text.secondary" sx={{ mb: 1 }}>
                    Os componentes de que os do canal dependem direto, por API, endpoint ou evento.
                  </Typography>
                  {data.behind.length === 0 ? (
                    <Typography variant="body2" color="text.secondary">
                      Nenhuma dependência afirmada.
                    </Typography>
                  ) : (
                    <Table size="small">
                      <TableHead>
                        <TableRow>
                          <TableCell>Componente</TableCell>
                          <TableCell>Dono</TableCell>
                          <TableCell>Usado por</TableCell>
                          <TableCell align="right">Fontes</TableCell>
                        </TableRow>
                      </TableHead>
                      <TableBody>
                        {data.behind.map((b) => {
                          const deps = data.dependencies.filter((d) => d.to === b.key);
                          const facts: Fact[] = deps.flatMap((d) => [...d.facts.dependent, ...d.facts.provider]);
                          const users = data.components.filter((c) => b.usedBy.includes(c.node.key));
                          return (
                            <TableRow key={b.key} hover>
                              <TableCell>
                                <NodeLink node={b} />
                              </TableCell>
                              <TableCell>
                                <Owners owners={b.owners} of={displayName(b)} />
                              </TableCell>
                              <TableCell>
                                <Stack spacing={0.5}>
                                  {users.map((u) => (
                                    <NodeLink key={u.node.key} node={u.node} />
                                  ))}
                                </Stack>
                              </TableCell>
                              <TableCell align="right">
                                <FactsBadge facts={facts} title={`Dependências de ${name} em ${displayName(b)}`} />
                              </TableCell>
                            </TableRow>
                          );
                        })}
                      </TableBody>
                    </Table>
                  )}
                </Section>
              </>
            )}
            {tab === "relacoes" && <Relations nodeKey={data.channel.key} />}
          </>
        );
      }}
    </QueryView>
  );
}

function Owners({ owners, of }: { owners: Edge[]; of: string }) {
  if (owners.length === 0) {
    return (
      <Typography variant="body2" color="text.secondary">
        sem dono afirmado
      </Typography>
    );
  }
  return (
    <Stack spacing={0.5}>
      {owners.map((o) => (
        <Stack key={o.node.key} direction="row" spacing={1} sx={{ alignItems: "center" }}>
          <NodeLink node={o.node} />
          <FactsBadge facts={o.facts} title={`Dono de ${of}`} subtitle={o.node.key} />
        </Stack>
      ))}
    </Stack>
  );
}
