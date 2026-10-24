import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import {
  Alert,
  Box,
  Button,
  Collapse,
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
import { retireNode, retireScope } from "@/lib/api";
import { formatDate, scopeText } from "@/lib/facts";
import { displayName, NODE_TYPES, relationLabel, typeLabel } from "@/lib/nodes";
import { useGraphQuery } from "@/lib/queries";
import type { NodePart, NodeParts, NodeScopes } from "@/lib/types";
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

const plural = (type: string, n: number) => (n === 1 ? typeLabel(type) : NODE_TYPES[type]?.plural ?? type);
const SHOWN = 8;
const lowerFirst = (s: string) => s.charAt(0).toLowerCase() + s.slice(1);

/** As partes de um tipo, cada uma com a caixa: as primeiras aparecem, o resto abre em "mostrar todas". */
function PartGroup({ type, parts, chosen, toggle, disabled }: { type: string; parts: NodePart[]; chosen: Set<string>; toggle: (keys: string[], on: boolean) => void; disabled: boolean }) {
  const [all, setAll] = useState(false);
  const on = parts.filter((p) => chosen.has(p.key)).length;
  const item = (p: NodePart) => (
    <FormControlLabel
      key={p.key}
      sx={{ display: "flex", ml: 2 }}
      control={<Checkbox size="small" checked={chosen.has(p.key)} onChange={(e) => toggle([p.key], e.target.checked)} disabled={disabled} />}
      label={
        <Typography variant="body2">
          {displayName(p)}{" "}
          <Typography component="span" variant="body2" color="text.secondary">
            · {lowerFirst(relationLabel(p.via, "in"))} {displayName({ key: p.of })}
          </Typography>
        </Typography>
      }
    />
  );
  return (
    <Box>
      <FormControlLabel
        control={
          <Checkbox
            size="small"
            checked={on === parts.length}
            indeterminate={on > 0 && on < parts.length}
            onChange={(e) => toggle(parts.map((p) => p.key), e.target.checked)}
            disabled={disabled}
          />
        }
        label={
          <Typography variant="body2" sx={{ fontWeight: 600 }}>
            {plural(type, parts.length)} ({parts.length})
          </Typography>
        }
      />
      {parts.slice(0, SHOWN).map(item)}
      {parts.length > SHOWN && (
        <>
          <Collapse in={all}>{parts.slice(SHOWN).map(item)}</Collapse>
          <Button size="small" sx={{ ml: 4 }} onClick={() => setAll(!all)}>
            {all ? "Mostrar menos" : `Mostrar mais ${parts.length - SHOWN}`}
          </Button>
        </>
      )}
    </Box>
  );
}

/**
 * O nó deixou de existir, segundo quem está na sessão: ele e as partes escolhidas (as que só existem por causa dele,
 * de `node_parts`, já marcadas) viram stale, em todas as fontes, sem apagar o histórico. Não é definitivo: a próxima
 * carga de uma fonte que ainda o afirme o traz de volta. Por isso a janela mostra quem ainda o afirma (`node_scopes`).
 */
export function RetireNodeDialog({ node, onClose }: { node: IdentityNode; onClose: () => void }) {
  const queryClient = useQueryClient();
  const partsQuery = useGraphQuery<NodeParts>("node_parts", { node: node.key });
  const scopesQuery = useGraphQuery<NodeScopes>("node_scopes", { node: node.key });
  const { reason, evidence, fields, filled } = useRetireFields();
  const [unchecked, setUnchecked] = useState<Set<string>>(new Set());
  const [running, setRunning] = useState(false);
  const [error, setError] = useState("");
  const name = displayName(node);
  const parts = partsQuery.data?.parts ?? [];
  const chosen = new Set(parts.map((p) => p.key).filter((k) => !unchecked.has(k)));
  const byType = [...new Set(parts.map((p) => p.type))].map((t) => [t, parts.filter((p) => p.type === t)] as const);
  const toggle = (keys: string[], on: boolean) => {
    const next = new Set(unchecked);
    for (const k of keys) {
      if (on) next.delete(k);
      else next.add(k);
    }
    setUnchecked(next);
  };
  // Quem ainda afirma o nó, fonte a fonte: cada uma o traz de volta se carregar afirmando-o de novo.
  const asserting = (scopesQuery.data?.scopes ?? []).flatMap((s) =>
    s.sources.map((src) => ({ ...src, scope: s.scope, shared: s.sameType > 0 })),
  );

  async function submit() {
    setRunning(true);
    setError("");
    try {
      await retireNode(node.key, [...chosen], reason, evidence);
      await queryClient.invalidateQueries();
      onClose();
    } catch (e) {
      setError((e as Error).message);
      setRunning(false);
    }
  }

  const loading = partsQuery.isLoading || scopesQuery.isLoading;
  const failed = partsQuery.error ?? scopesQuery.error;
  return (
    <Dialog open onClose={() => !running && onClose()} fullWidth maxWidth="md">
      <DialogTitle>{name} deixou de existir</DialogTitle>
      <DialogContent>
        <Stack spacing={2} sx={{ pt: 1 }}>
          <Typography variant="body2" color="text.secondary">
            {name} sai do retrato atual agora, em todas as fontes, sem apagar o histórico, e fica registrado em seu nome. Se alguma fonte voltar a
            afirmá-lo numa carga, ele volta.
          </Typography>
          {loading && <CircularProgress size={24} />}
          {failed && <Alert severity="error">{failed.message}</Alert>}
          {parts.length > 0 && (
            <Box>
              <Typography variant="subtitle2">Vai junto</Typography>
              <Typography variant="body2" color="text.secondary" sx={{ mb: 0.5 }}>
                O que só existe por causa de {name}. Desmarque o que continua existindo.
              </Typography>
              {byType.map(([type, ps]) => (
                <PartGroup key={type} type={type} parts={ps} chosen={chosen} toggle={toggle} disabled={running} />
              ))}
            </Box>
          )}
          {asserting.length > 0 && (
            <Box>
              <Typography variant="subtitle2">Quem ainda afirma {name}</Typography>
              <Typography variant="body2" color="text.secondary" sx={{ mb: 0.5 }}>
                Se uma destas fontes carregar de novo afirmando {name}, ele volta.
              </Typography>
              {asserting.map((a) => (
                <Typography key={`${a.source} ${scopeText(a.scope)}`} variant="body2" sx={{ ml: 2 }}>
                  <strong>{a.source}</strong>{" "}
                  <Typography component="span" variant="body2" color="text.secondary">
                    ({scopeText(a.scope)}) · último retrato {formatDate(a.lastObservedAt)}
                    {a.shared && ` · lista outros ${plural(node.type, 2).toLowerCase()} e continua publicando: tire ${name} de lá também`}
                  </Typography>
                </Typography>
              ))}
            </Box>
          )}
          {error && <Alert severity="error">{error}</Alert>}
          {fields}
        </Stack>
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose} disabled={running}>
          Cancelar
        </Button>
        <Button variant="contained" color="warning" disabled={running || loading || !filled} onClick={submit}>
          {running ? "Aposentando…" : chosen.size > 0 ? `Aposentar ${name} e ${chosen.size} ${chosen.size === 1 ? "parte" : "partes"}` : `Aposentar ${name}`}
        </Button>
      </DialogActions>
    </Dialog>
  );
}
