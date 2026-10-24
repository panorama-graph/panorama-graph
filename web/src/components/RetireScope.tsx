import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import {
  Alert,
  Box,
  Button,
  Checkbox,
  CircularProgress,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  FormControlLabel,
  Stack,
  TextField,
  Typography,
} from "@mui/material";
import { retireScope } from "@/lib/api";
import { formatDate, scopeText } from "@/lib/facts";
import { displayName, NODE_TYPES, typeLabel } from "@/lib/nodes";
import { useGraphQuery } from "@/lib/queries";
import type { NodeScope, NodeScopes } from "@/lib/types";
import type { IdentityNode } from "./NodeCuration";

/** O motivo e a evidência da aposentadoria, os dois obrigatórios. */
function useRetireFields() {
  const [reason, setReason] = useState("");
  const [evidence, setEvidence] = useState("");
  const fields = (
    <>
      <TextField
        fullWidth
        multiline
        minRows={2}
        label="Motivo"
        helperText="Por que deixou de existir."
        value={reason}
        onChange={(e) => setReason(e.target.value)}
        slotProps={{ htmlInput: { maxLength: 1000 } }}
      />
      <TextField
        fullWidth
        label="Evidência"
        helperText="Onde isso está registrado: o ticket, a remoção do repositório, o registro no portal."
        value={evidence}
        onChange={(e) => setEvidence(e.target.value)}
        slotProps={{ htmlInput: { maxLength: 2000 } }}
      />
    </>
  );
  return { reason: reason.trim(), evidence: evidence.trim(), fields, filled: reason.trim() !== "" && evidence.trim() !== "" };
}

/**
 * Aposenta um escopo que deixou de existir, em nome de quem está na sessão: toda fonte que carregou nele recebe o
 * equivalente a um retrato vazio, e o que ela afirmava vira stale. Vale para todas as fontes do escopo, não só a da linha.
 */
export function RetireScopeDialog({ scope, sources, onClose }: { scope: Record<string, string>; sources: string[]; onClose: () => void }) {
  const queryClient = useQueryClient();
  const { reason, evidence, fields, filled } = useRetireFields();
  const [running, setRunning] = useState(false);
  const [error, setError] = useState("");

  async function submit() {
    setRunning(true);
    setError("");
    try {
      await retireScope(scope, reason, evidence);
      // O que as fontes afirmavam virou stale em todas as telas: tudo é relido.
      await queryClient.invalidateQueries();
      onClose();
    } catch (e) {
      setError((e as Error).message);
      setRunning(false);
    }
  }

  return (
    <Dialog open onClose={() => !running && onClose()} fullWidth maxWidth="sm">
      <DialogTitle>Aposentar o escopo {scopeText(scope)}</DialogTitle>
      <DialogContent>
        <Stack spacing={2} sx={{ pt: 1 }}>
          <Alert severity="info">
            Para o que deixou de existir e cujas fontes não vão mais publicar. Tudo o que {sources.length > 1 ? "as fontes" : "a fonte"}{" "}
            <strong>{sources.join(", ")}</strong> {sources.length > 1 ? "afirmam" : "afirma"} neste escopo vira stale, sem apagar o histórico; uma carga
            nova no escopo volta a valer. A aposentadoria fica registrada em seu nome.
          </Alert>
          {error && <Alert severity="error">{error}</Alert>}
          {fields}
        </Stack>
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose} disabled={running}>
          Cancelar
        </Button>
        <Button variant="contained" color="warning" disabled={running || !filled} onClick={submit}>
          {running ? "Aposentando…" : "Aposentar"}
        </Button>
      </DialogActions>
    </Dialog>
  );
}

const plural = (type: string, n: number) => (n === 1 ? typeLabel(type) : NODE_TYPES[type]?.plural ?? type).toLowerCase();

/** O que a fonte afirma do nó no escopo: o próprio nó e quantas relações dele. */
function assertsText(s: NodeScope["sources"][number]): string {
  const parts = [...(s.node ? ["o nó"] : []), ...(s.relations > 0 ? [`${s.relations} ${s.relations === 1 ? "relação" : "relações"}`] : [])];
  return parts.length > 0 ? parts.join(" e ") : "nada dele";
}

/**
 * O nó deixou de existir: mostra os escopos que ainda o afirmam e aposenta os escolhidos, em nome de quem está na
 * sessão. A regra continua por escopo (vale para todas as fontes e para tudo o que o escopo afirma); a entrada é pelo nó.
 * Vêm marcados os escopos que não afirmam outro nó do mesmo tipo; o que afirma (um catálogo, quem chama o nó) tira o nó
 * no próximo retrato da fonte.
 */
export function RetireNodeDialog({ node, onClose }: { node: IdentityNode; onClose: () => void }) {
  const queryClient = useQueryClient();
  const query = useGraphQuery<NodeScopes>("node_scopes", { node: node.key });
  const { reason, evidence, fields, filled } = useRetireFields();
  const [unchecked, setUnchecked] = useState<Set<string>>(new Set());
  const [checked, setChecked] = useState<Set<string>>(new Set());
  const [running, setRunning] = useState(false);
  const [errors, setErrors] = useState<string[]>([]);
  const name = displayName(node);
  const scopes = query.data?.scopes ?? [];
  // Marcado por padrão quando o escopo não afirma outro nó do mesmo tipo; a pessoa muda.
  const isChecked = (s: NodeScope) => {
    const id = scopeText(s.scope);
    return s.sameType === 0 ? !unchecked.has(id) : checked.has(id);
  };
  const toggle = (s: NodeScope) => {
    const id = scopeText(s.scope);
    const set = s.sameType === 0 ? unchecked : checked;
    const next = new Set(set);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    (s.sameType === 0 ? setUnchecked : setChecked)(next);
  };
  const selected = scopes.filter(isChecked);

  async function submit() {
    setRunning(true);
    setErrors([]);
    // Cada escopo é uma aposentadoria (uma transação): o que falhar fica na lista, o resto vale.
    const failed: string[] = [];
    for (const s of selected) {
      try {
        await retireScope(s.scope, reason, evidence);
      } catch (e) {
        failed.push(`${scopeText(s.scope)}: ${(e as Error).message}`);
      }
    }
    await queryClient.invalidateQueries();
    setRunning(false);
    if (failed.length > 0) setErrors(failed);
    else onClose();
  }

  return (
    <Dialog open onClose={() => !running && onClose()} fullWidth maxWidth="md">
      <DialogTitle>{name} deixou de existir</DialogTitle>
      <DialogContent>
        <Stack spacing={2} sx={{ pt: 1 }}>
          <Typography variant="body2" color="text.secondary">
            {name} sai do retrato atual quando nenhuma fonte o afirma mais. A fonte que continua publicando o tira sozinha no próximo retrato. Aqui você
            aposenta os escopos cujas fontes não vão mais publicar (ex.: repositório excluído): tudo o que o escopo afirma vira stale, em todas as fontes
            dele, sem apagar o histórico. A aposentadoria fica registrada em seu nome.
          </Typography>
          {query.isLoading && <CircularProgress size={24} />}
          {query.error && <Alert severity="error">{query.error.message}</Alert>}
          {query.data && scopes.length === 0 && (
            <Alert severity="success">Nenhuma fonte afirma mais {name}: ele já saiu do retrato atual.</Alert>
          )}
          {scopes.map((s) => (
            <Box key={scopeText(s.scope)} sx={{ border: 1, borderColor: "divider", borderRadius: 1, p: 1.5 }}>
              <FormControlLabel
                control={<Checkbox size="small" checked={isChecked(s)} onChange={() => toggle(s)} disabled={running} />}
                label={
                  <Typography variant="body2" sx={{ fontWeight: 600 }}>
                    {scopeText(s.scope)}
                  </Typography>
                }
              />
              <Box sx={{ pl: 4 }}>
                {s.sources.map((src) => (
                  <Typography key={src.source} variant="body2" color="text.secondary">
                    {src.source}: {assertsText(src)} · último retrato {formatDate(src.lastObservedAt)}
                  </Typography>
                ))}
                {s.others.length > 0 && (
                  <Typography variant="body2" color="text.secondary">
                    Também neste escopo:{" "}
                    {s.others.map((o, i) => (
                      <span key={o.type} title={o.sample.map((n) => displayName(n)).join(", ") + (o.count > o.sample.length ? "…" : "")}>
                        {i > 0 && ", "}
                        {o.count} {plural(o.type, o.count)}
                      </span>
                    ))}
                  </Typography>
                )}
                {s.sameType > 0 && (
                  <Alert severity="warning" sx={{ mt: 1, py: 0 }}>
                    Não é só de {name}: afirma também {s.sameType === 1 ? "outro" : `outros ${s.sameType}`} {plural(node.type, s.sameType)} (
                    {s.others.find((o) => o.type === node.type)?.sample.map((n) => displayName(n)).join(", ")}
                    {s.sameType > 5 ? "…" : ""}). {name} sai daqui no próximo retrato da fonte; aposente só se tudo isso deixou de existir.
                  </Alert>
                )}
              </Box>
            </Box>
          ))}
          {errors.map((e) => (
            <Alert key={e} severity="error">
              {e}
            </Alert>
          ))}
          {scopes.length > 0 && fields}
        </Stack>
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose} disabled={running}>
          {scopes.length === 0 ? "Fechar" : "Cancelar"}
        </Button>
        {scopes.length > 0 && (
          <Button variant="contained" color="warning" disabled={running || !filled || selected.length === 0} onClick={submit}>
            {running ? "Aposentando…" : `Aposentar ${selected.length} ${selected.length === 1 ? "escopo" : "escopos"}`}
          </Button>
        )}
      </DialogActions>
    </Dialog>
  );
}
