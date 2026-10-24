import { Fragment, useState } from "react";
import { Link as RouterLink } from "react-router-dom";
import { Chip, Collapse, FormControlLabel, IconButton, Link, Stack, Switch, Table, TableBody, TableCell, TableHead, TableRow, Typography } from "@mui/material";
import { ChevronDown, ChevronRight } from "lucide-react";
import { useGraphQuery } from "@/lib/queries";
import { useTo, useUrlParam } from "@/lib/nav";
import type { SourcesStatus } from "@/lib/types";
import { formatDate, scopeText } from "@/lib/facts";
import { QueryView } from "@/components/QueryView";
import { PageHeader, Section } from "@/components/Section";
import { Evidence } from "@/components/Evidence";
import { StateChip } from "@/components/FactsBadge";
import { LoadCounts as Counts } from "@/components/LoadCounts";

/**
 * De onde vêm os fatos (sources_status): as fontes e os escopos que cada uma carrega, o último retrato de cada
 * escopo, as cargas recentes e, por tipo de fato, quais fontes o publicam. Tipo sem fonte quer dizer sem dados.
 */
export function Sources() {
  // Por padrão, só as cargas que mudaram algo; "Mostrar todas" (?todas=1) traz também as que repetiram o retrato.
  const [all, setAll] = useUrlParam("todas");
  const query = useGraphQuery<SourcesStatus>("sources_status", { limit: 50, ...(all ? {} : { changedOnly: true }) });
  const to = useTo();
  return (
    <>
      <PageHeader title="Fontes e cargas" subtitle="Cada fonte envia o retrato de um escopo; o que some do retrato deixa de valer (stale), sem apagar o histórico." />
      <QueryView query={query}>
        {(data) => (
          <>
            <Section title="Cobertura por tipo de fato">
              <Table size="small">
                <TableHead>
                  <TableRow>
                    <TableCell>Tipo de fato</TableCell>
                    <TableCell>Publicado por</TableCell>
                  </TableRow>
                </TableHead>
                <TableBody>
                  {data.coverage.map((c) => (
                    <TableRow key={c.kind}>
                      <TableCell>{c.what}</TableCell>
                      <TableCell>
                        {c.sources.length === 0 ? (
                          <Chip size="small" color="warning" variant="outlined" label="nenhuma fonte: sem dados, não quer dizer que não existe" />
                        ) : (
                          <Stack direction="row" spacing={1} useFlexGap sx={{ flexWrap: "wrap" }}>
                            {c.sources.map((s) => (
                              <Chip key={s.source} size="small" label={`${s.source} · ${s.scopes} escopo${s.scopes > 1 ? "s" : ""}`} />
                            ))}
                          </Stack>
                        )}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </Section>
            <Section title="Fontes" count={data.sources.length}>
              <Table size="small">
                <TableHead>
                  <TableRow>
                    <TableCell width={40} />
                    <TableCell>Fonte</TableCell>
                    <TableCell>Escopos</TableCell>
                    <TableCell>Último retrato</TableCell>
                  </TableRow>
                </TableHead>
                <TableBody>
                  {data.sources.map((s) => (
                    <SourceRow key={s.source} source={s} />
                  ))}
                </TableBody>
              </Table>
            </Section>
            <Section
              title={all ? "Cargas recentes" : "Cargas recentes que mudaram algo"}
              count={data.loads.length}
              actions={
                <FormControlLabel
                  control={<Switch size="small" checked={!!all} onChange={(e) => setAll(e.target.checked ? "1" : "")} />}
                  label={<Typography variant="body2">Mostrar todas</Typography>}
                />
              }
            >
              <Typography variant="body2" color="text.secondary" sx={{ mb: 1 }}>
                {all
                  ? "Todas as cargas, inclusive as que repetiram o retrato anterior. Abra uma para ver o que ela mudou."
                  : "As que repetiram o retrato anterior, sem mudar nada, ficam de fora. Abra uma carga para ver o que ela mudou."}
              </Typography>
              <Table size="small">
                <TableHead>
                  <TableRow>
                    <TableCell>Recebida em</TableCell>
                    <TableCell>Fonte</TableCell>
                    <TableCell>Escopo</TableCell>
                    <TableCell>Retrato de</TableCell>
                    <TableCell>Resultado</TableCell>
                  </TableRow>
                </TableHead>
                <TableBody>
                  {data.loads.map((l) => (
                    <TableRow key={l.id}>
                      <TableCell sx={{ whiteSpace: "nowrap" }}>
                        <Link component={RouterLink} to={to(`/fontes/cargas/${encodeURIComponent(l.id)}`)} underline="hover">
                          {formatDate(l.receivedAt)}
                        </Link>
                      </TableCell>
                      <TableCell>
                        <Stack direction="row" spacing={1} sx={{ alignItems: "center" }}>
                          <span>{l.source}</span>
                          {l.state === "inferred" && <StateChip state={l.state} />}
                        </Stack>
                      </TableCell>
                      <TableCell sx={{ fontSize: 13 }}>{scopeText(l.scope)}</TableCell>
                      <TableCell sx={{ whiteSpace: "nowrap" }}>{formatDate(l.observedAt)}</TableCell>
                      <TableCell>
                        <Counts counts={l.counts} />
                        {l.retired && (
                          <Typography variant="body2" color="text.secondary" sx={{ mt: 0.5 }}>
                            Escopo aposentado por {l.retired.by}: {l.retired.reason} (<Evidence value={l.retired.evidence} />)
                          </Typography>
                        )}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </Section>
          </>
        )}
      </QueryView>
    </>
  );
}

function SourceRow({ source }: { source: SourcesStatus["sources"][number] }) {
  const [open, setOpen] = useState(false);
  return (
    <Fragment>
      <TableRow hover onClick={() => setOpen(!open)} sx={{ cursor: "pointer" }}>
        <TableCell>
          <IconButton size="small" aria-label={open ? "Recolher" : "Expandir"}>
            {open ? <ChevronDown size={16} /> : <ChevronRight size={16} />}
          </IconButton>
        </TableCell>
        <TableCell sx={{ fontWeight: 600 }}>{source.source}</TableCell>
        <TableCell>{source.scopeCount}</TableCell>
        <TableCell>{formatDate(source.lastObservedAt)}</TableCell>
      </TableRow>
      <TableRow>
        <TableCell colSpan={4} sx={{ py: 0, borderBottom: open ? undefined : 0 }}>
          <Collapse in={open} unmountOnExit>
            <Table size="small" sx={{ my: 1 }}>
              <TableHead>
                <TableRow>
                  <TableCell>Escopo</TableCell>
                  <TableCell>Retrato de</TableCell>
                  <TableCell>Último resultado</TableCell>
                </TableRow>
              </TableHead>
              <TableBody>
                {source.scopes.map((sc, i) => (
                  <TableRow key={i}>
                    <TableCell sx={{ fontSize: 13 }}>
                      <Stack direction="row" spacing={1} sx={{ alignItems: "center" }}>
                        <span>{scopeText(sc.scope)}</span>
                        {sc.state === "inferred" && <StateChip state={sc.state} />}
                      </Stack>
                    </TableCell>
                    <TableCell sx={{ whiteSpace: "nowrap" }}>{formatDate(sc.lastObservedAt)}</TableCell>
                    <TableCell>
                      {sc.counts && <Counts counts={sc.counts} />}
                      {sc.retired && <Chip size="small" variant="outlined" label={`aposentado por ${sc.retired.by}`} title={sc.retired.reason} sx={{ ml: 1 }} />}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </Collapse>
        </TableCell>
      </TableRow>
    </Fragment>
  );
}
