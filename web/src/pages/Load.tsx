import { useMemo, useState, type ReactNode } from "react";
import { Link as RouterLink, useParams } from "react-router-dom";
import { useQueryClient } from "@tanstack/react-query";
import {
  Alert,
  Box,
  Button,
  Checkbox,
  Chip,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  Link,
  Stack,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableRow,
  TextField,
  Tooltip,
  Typography,
} from "@mui/material";
import { curate, revokeCuration } from "@/lib/api";
import { useGraphQuery } from "@/lib/queries";
import type { LoadChange, LoadGet } from "@/lib/types";
import { formatDate, scopeText } from "@/lib/facts";
import { CHANGE_LABELS, awaitsDecision, changeFact, changeId, changeTitle, curationTarget, loadGraph } from "@/lib/loads";
import type { ChangeMark } from "@/lib/graphLayout";
import { displayName, relationLabel } from "@/lib/nodes";
import { useTo, useUrlParam } from "@/lib/nav";
import { QueryView } from "@/components/QueryView";
import { PageHeader, Section } from "@/components/Section";
import { GraphView, MARK_STYLES } from "@/components/GraphView";
import { NodeLink } from "@/components/NodeLink";
import { Evidence } from "@/components/Evidence";
import { FactsBadge, StateChip } from "@/components/FactsBadge";
import { LoadCounts } from "@/components/LoadCounts";
import { useSession } from "@/components/AuthGate";

/** Acima disto o desenho não ajuda a ler: fica só a lista. */
const MAX_GRAPH_NODES = 80;

const MARKS: ChangeMark[] = ["created", "updated", "stale"];

/**
 * O que uma carga mudou (load_get), comparado à carga anterior do mesmo escopo: o grafo com o que entrou, mudou e
 * saiu, e a lista com a evidência de cada fato. Os fatos inferidos que entraram ou mudaram se confirmam ou se
 * rejeitam aqui, um a um ou em lote, com o motivo (`/v1/curation`); o que é observado e o que saiu só aparecem.
 */
export function Load() {
  const { id = "" } = useParams();
  const query = useGraphQuery<LoadGet>("load_get", { load: id });
  return <QueryView query={query}>{(data) => <LoadView data={data} />}</QueryView>;
}

function LoadView({ data }: { data: LoadGet }) {
  const { load, previous } = data;
  const to = useTo();
  const pending = data.changes.filter(awaitsDecision).length;
  return (
    <>
      <PageHeader
        overline="Carga"
        title={load.source}
        subtitle={
          <>
            {scopeText(load.scope)} · retrato de {formatDate(load.observedAt)}, recebido em {formatDate(load.receivedAt)}
            {load.loadedBy && ` de ${load.loadedBy}`}
            {load.producer && ` · montado por ${load.producer.name} ${load.producer.version}`}
          </>
        }
        actions={load.state && <StateChip state={load.state} />}
      />
      <Section
        title="Resultado"
        actions={
          <Link component={RouterLink} to={to("/fontes")} variant="body2">
            Todas as cargas
          </Link>
        }
      >
        <LoadCounts counts={load.counts} />
        <Typography variant="body2" color="text.secondary" sx={{ mt: 0.5 }}>
          {previous
            ? `Comparada à carga anterior do mesmo escopo, com o retrato de ${formatDate(previous.observedAt)}.`
            : "Primeira carga do escopo: tudo o que ela afirmou entrou."}
        </Typography>
        {load.retired && (
          <Typography variant="body2" color="text.secondary" sx={{ mt: 0.5 }}>
            Escopo aposentado por {load.retired.by}: {load.retired.reason} (<Evidence value={load.retired.evidence} />)
          </Typography>
        )}
      </Section>
      {!data.recorded ? (
        <Alert severity="info" sx={{ mb: 2 }}>
          Esta carga é anterior ao registro do que cada carga muda: dela, só as contagens existem.
        </Alert>
      ) : data.total === 0 ? (
        <Alert severity="success" sx={{ mb: 2 }}>
          Nada mudou: a fonte afirmou o mesmo que na carga anterior.
        </Alert>
      ) : (
        <>
          {pending > 0 && (
            <Alert severity="warning" sx={{ mb: 2 }}>
              {pending === 1 ? "Um fato desta carga foi decidido" : `${pending} fatos desta carga foram decididos`} por um agente
              (inferidos). Eles já valem como contexto. Confirme o que você conferiu e rejeite o que está errado: a rejeição vale
              também para as próximas cargas.
            </Alert>
          )}
          <LoadGraph data={data} />
          <Changes data={data} />
        </>
      )}
    </>
  );
}

function LoadGraph({ data }: { data: LoadGet }) {
  const { nodes, edges } = useMemo(() => loadGraph(data), [data]);
  return (
    <Section title="No grafo" count={nodes.length}>
      <Stack direction="row" spacing={2} useFlexGap sx={{ mb: 1, flexWrap: "wrap" }}>
        {MARKS.map((m) => (
          <Stack key={m} direction="row" spacing={0.75} sx={{ alignItems: "center" }}>
            <Box sx={{ width: 22, borderTop: 2, borderColor: MARK_STYLES[m].color, borderTopStyle: m === "stale" ? "dashed" : "solid" }} />
            <Typography variant="caption">{CHANGE_LABELS[m].one}</Typography>
          </Stack>
        ))}
        <Typography variant="caption" color="text.secondary">
          Nó sem marca: só a ponta de uma relação que mudou. Clique numa seta para ver a afirmação.
        </Typography>
      </Stack>
      {nodes.length > MAX_GRAPH_NODES ? (
        <Typography variant="body2" color="text.secondary">
          A carga toca {nodes.length} nós, demais para o desenho ajudar. Veja a lista abaixo.
        </Typography>
      ) : (
        <GraphView nodes={nodes} edges={edges} height={Math.min(640, 160 + nodes.length * 50)} />
      )}
    </Section>
  );
}

type Decision = { kind: "confirm" | "reject"; changes: LoadChange[] } | { kind: "revoke"; change: LoadChange };

function Changes({ data }: { data: LoadGet }) {
  const session = useSession();
  // Só uma pessoa decide; a instância anônima conta como uma.
  const canDecide = !!session?.identity && session.identity.kind !== "service";
  const [filter, setFilter] = useUrlParam("mudanca");
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [decision, setDecision] = useState<Decision | null>(null);

  const names = useMemo(() => new Map(data.nodes.map((n) => [n.key, displayName(n)])), [data.nodes]);
  const shown = data.changes.filter((c) => !filter || c.change === filter);
  const open = shown.filter(awaitsDecision);
  const picked = data.changes.filter((c) => selected.has(changeId(c)) && awaitsDecision(c));
  const toggle = (id: string) =>
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  const allPicked = open.length > 0 && open.every((c) => selected.has(changeId(c)));

  return (
    <Section
      title="O que mudou"
      count={data.total}
      actions={
        <Stack direction="row" spacing={1} useFlexGap sx={{ flexWrap: "wrap" }}>
          <Chip label="Todas" size="small" color={filter ? "default" : "primary"} onClick={() => setFilter("")} />
          {MARKS.map((m) => {
            const n = data.changes.filter((c) => c.change === m).length;
            return n > 0 ? (
              <Chip key={m} label={`${CHANGE_LABELS[m].group} ${n}`} size="small" color={filter === m ? "primary" : "default"} onClick={() => setFilter(m)} />
            ) : null;
          })}
        </Stack>
      }
    >
      {data.truncated && (
        <Alert severity="info" sx={{ mb: 1 }}>
          Mostrando {data.changes.length} de {data.total} mudanças.
        </Alert>
      )}
      {canDecide && picked.length > 0 && (
        <Stack direction="row" spacing={1} sx={{ alignItems: "center", mb: 1, p: 1, borderRadius: 1, bgcolor: "action.hover" }}>
          <Typography variant="body2" sx={{ flex: 1 }}>
            {picked.length === 1 ? "1 fato selecionado" : `${picked.length} fatos selecionados`}
          </Typography>
          <Button size="small" variant="contained" color="success" onClick={() => setDecision({ kind: "confirm", changes: picked })}>
            Confirmar
          </Button>
          <Button size="small" variant="outlined" color="error" onClick={() => setDecision({ kind: "reject", changes: picked })}>
            Rejeitar
          </Button>
        </Stack>
      )}
      <Table size="small">
        <TableHead>
          <TableRow>
            {canDecide && (
              <TableCell padding="checkbox">
                <Tooltip title={open.length > 0 ? "Selecionar os que esperam decisão" : "Nada espera decisão"}>
                  <span>
                    <Checkbox
                      size="small"
                      disabled={open.length === 0}
                      checked={allPicked}
                      indeterminate={!allPicked && open.some((c) => selected.has(changeId(c)))}
                      onChange={() => setSelected(allPicked ? new Set() : new Set(open.map(changeId)))}
                      slotProps={{ input: { "aria-label": "Selecionar os que esperam decisão" } }}
                    />
                  </span>
                </Tooltip>
              </TableCell>
            )}
            <TableCell>Fato</TableCell>
            <TableCell>Evidência e o que mudou</TableCell>
            <TableCell>Fonte e estado</TableCell>
            {canDecide && <TableCell />}
          </TableRow>
        </TableHead>
        <TableBody>
          {shown.map((c) => {
            const id = changeId(c);
            return (
              <TableRow key={id} sx={c.change === "stale" ? { opacity: 0.7 } : undefined}>
                {canDecide && (
                  <TableCell padding="checkbox">
                    {awaitsDecision(c) && (
                      <Checkbox size="small" checked={selected.has(id)} onChange={() => toggle(id)} slotProps={{ input: { "aria-label": changeTitle(c, names) } }} />
                    )}
                  </TableCell>
                )}
                <TableCell>
                  <FactCell change={c} data={data} />
                </TableCell>
                <TableCell>
                  <WhatChanged change={c} />
                </TableCell>
                <TableCell>
                  <Stack spacing={0.5} sx={{ alignItems: "flex-start" }}>
                    <FactsBadge facts={[changeFact(c, data.load)]} title={changeTitle(c, names)} subtitle={`${CHANGE_LABELS[c.change].one} nesta carga`} />
                    <StateChip state={c.state} />
                    {c.decision && (
                      <Tooltip title={`${c.decision.reason} (${formatDate(c.decision.at)})`}>
                        <Chip
                          size="small"
                          variant="outlined"
                          color={c.decision.kind === "confirm" ? "success" : "error"}
                          label={`${c.decision.kind === "confirm" ? "confirmado" : "rejeitado"} por ${c.decision.by}`}
                        />
                      </Tooltip>
                    )}
                  </Stack>
                </TableCell>
                {canDecide && (
                  <TableCell sx={{ whiteSpace: "nowrap" }}>
                    {awaitsDecision(c) && (
                      <>
                        <Button size="small" color="success" onClick={() => setDecision({ kind: "confirm", changes: [c] })}>
                          Confirmar
                        </Button>
                        <Button size="small" color="error" onClick={() => setDecision({ kind: "reject", changes: [c] })}>
                          Rejeitar
                        </Button>
                      </>
                    )}
                    {c.decision && (
                      <Button size="small" color="inherit" onClick={() => setDecision({ kind: "revoke", change: c })}>
                        Revogar
                      </Button>
                    )}
                  </TableCell>
                )}
              </TableRow>
            );
          })}
        </TableBody>
      </Table>
      {decision && (
        <DecisionDialog
          decision={decision}
          names={names}
          onClose={(done) => {
            setDecision(null);
            if (done.length > 0) setSelected((prev) => new Set([...prev].filter((x) => !done.includes(x))));
          }}
        />
      )}
    </Section>
  );
}

/** O fato: o nó, ou a relação com as duas pontas, e a marca do que a carga fez com ele. */
function FactCell({ change: c, data }: { change: LoadChange; data: LoadGet }) {
  const ref = (key: string) => data.nodes.find((n) => n.key === key) ?? { key };
  const mark = MARK_STYLES[c.change];
  let fact: ReactNode;
  if (c.node) {
    fact = <NodeLink node={ref(c.node.key)} showType />;
  } else {
    const r = c.relation!;
    fact = (
      <Stack direction="row" spacing={0.75} useFlexGap sx={{ alignItems: "center", flexWrap: "wrap" }}>
        <NodeLink node={ref(r.from)} />
        <Tooltip title={r.type}>
          <Typography variant="body2" color="text.secondary">
            {relationLabel(r.type)}
          </Typography>
        </Tooltip>
        <NodeLink node={ref(r.to)} />
        {r.identity && (
          <Typography variant="caption" color="text.secondary">
            ({Object.entries(r.identity).map(([k, v]) => `${k} ${v}`).join(", ")})
          </Typography>
        )}
      </Stack>
    );
  }
  return (
    <Stack direction="row" spacing={1} sx={{ alignItems: "flex-start" }}>
      <Chip size="small" label={CHANGE_LABELS[c.change].one} sx={{ bgcolor: mark.color, color: "#fff", fontWeight: 600, minWidth: 56 }} />
      <Box sx={{ minWidth: 0 }}>{fact}</Box>
    </Stack>
  );
}

const show = (v: unknown) => (v === null || v === undefined ? "—" : typeof v === "string" ? v : JSON.stringify(v));
const STATE_WORDS: Record<string, string> = { observed: "observado", inferred: "inferido", confirmed: "confirmado" };

/** A evidência e, no que mudou, o valor de antes ao lado do de agora; no que entrou, as propriedades. */
function WhatChanged({ change: c }: { change: LoadChange }) {
  const lines: ReactNode[] = [];
  const b = c.before;
  if (b?.status === "stale") lines.push("voltou a ser afirmado depois de ter saído");
  if (b?.state) lines.push(`estado: ${STATE_WORDS[b.state] ?? b.state} → ${STATE_WORDS[c.state] ?? c.state}`);
  for (const [p, old] of Object.entries(b?.props ?? {})) lines.push(`${p}: ${show(old)} → ${show(c.props?.[p])}`);
  if (!b) for (const [p, v] of Object.entries(c.props ?? {})) lines.push(`${p}: ${show(v)}`);
  return (
    <Stack spacing={0.25}>
      {b?.evidence ? (
        <Typography variant="body2" component="div">
          <Box component="span" sx={{ textDecoration: "line-through", opacity: 0.6 }}>
            <Evidence value={b.evidence} />
          </Box>{" "}
          → <Evidence value={c.evidence} />
        </Typography>
      ) : (
        <Evidence value={c.evidence} />
      )}
      {lines.map((l, i) => (
        <Typography key={i} variant="caption" color="text.secondary">
          {l}
        </Typography>
      ))}
    </Stack>
  );
}

const DIALOG_TEXT = {
  confirm: { title: "Confirmar", verb: "Confirmar", hint: "O que você conferiu, e onde. A confirmação fica em seu nome." },
  reject: { title: "Rejeitar", verb: "Rejeitar", hint: "Por que o fato está errado. Ele sai do retrato, também nas próximas cargas, até alguém revogar." },
  revoke: { title: "Revogar a decisão", verb: "Revogar", hint: "Por que a decisão deixa de valer. O fato volta a ser só o que as fontes afirmam." },
} as const;

/** Pede o motivo e manda as decisões, uma por fato; o que falhar fica listado, e o resto vale. */
function DecisionDialog({ decision, names, onClose }: { decision: Decision; names: Map<string, string>; onClose: (done: string[]) => void }) {
  const queryClient = useQueryClient();
  const [reason, setReason] = useState("");
  const [running, setRunning] = useState(false);
  const [failures, setFailures] = useState<{ title: string; message: string }[]>([]);
  const [done, setDone] = useState<string[]>([]);
  const text = DIALOG_TEXT[decision.kind];
  const changes = decision.kind === "revoke" ? [decision.change] : decision.changes;

  async function submit() {
    setRunning(true);
    const failed: { title: string; message: string }[] = [];
    const ok: string[] = [];
    for (const c of changes) {
      try {
        if (decision.kind === "revoke") await revokeCuration(c.decision!.id, reason.trim());
        else await curate(decision.kind, { ...curationTarget(c), reason: reason.trim() });
        ok.push(changeId(c));
      } catch (e) {
        failed.push({ title: changeTitle(c, names), message: (e as Error).message });
      }
    }
    // A decisão muda o que as outras telas mostram (o selo, o painel de afirmações): tudo é relido.
    await queryClient.invalidateQueries();
    setRunning(false);
    setDone(ok);
    if (failed.length === 0) onClose(ok);
    else setFailures(failed);
  }

  return (
    <Dialog open onClose={() => !running && onClose(done)} fullWidth maxWidth="sm">
      <DialogTitle>
        {text.title}
        {changes.length > 1 ? ` ${changes.length} fatos` : ""}
      </DialogTitle>
      <DialogContent>
        <Stack spacing={0.5} sx={{ mb: 2, maxHeight: 180, overflowY: "auto" }}>
          {changes.map((c) => (
            <Typography key={changeId(c)} variant="body2">
              {changeTitle(c, names)}
            </Typography>
          ))}
        </Stack>
        {failures.length > 0 ? (
          <Alert severity="error">
            {failures.length === changes.length ? "Nenhuma decisão foi gravada:" : `${changes.length - failures.length} gravadas; estas falharam:`}
            {failures.map((f, i) => (
              <Typography key={i} variant="body2" sx={{ mt: 0.5 }}>
                <b>{f.title}</b>: {f.message}
              </Typography>
            ))}
          </Alert>
        ) : (
          <TextField
            autoFocus
            fullWidth
            multiline
            minRows={2}
            label="Motivo"
            helperText={text.hint}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            slotProps={{ htmlInput: { maxLength: 2000 } }}
          />
        )}
      </DialogContent>
      <DialogActions>
        {failures.length > 0 ? (
          <Button onClick={() => onClose(done)}>Fechar</Button>
        ) : (
          <>
            <Button onClick={() => onClose([])} disabled={running}>
              Cancelar
            </Button>
            <Button
              variant="contained"
              color={decision.kind === "confirm" ? "success" : decision.kind === "reject" ? "error" : "primary"}
              disabled={running || reason.trim() === ""}
              onClick={submit}
            >
              {running ? "Gravando…" : text.verb}
            </Button>
          </>
        )}
      </DialogActions>
    </Dialog>
  );
}
