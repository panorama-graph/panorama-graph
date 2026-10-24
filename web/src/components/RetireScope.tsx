import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Alert, Button, Dialog, DialogActions, DialogContent, DialogTitle, Stack, TextField } from "@mui/material";
import { retireScope } from "@/lib/api";
import { scopeText } from "@/lib/facts";

/**
 * Aposenta um escopo que deixou de existir, em nome de quem está na sessão: toda fonte que carregou nele recebe o
 * equivalente a um retrato vazio, e o que ela afirmava vira stale. Vale para todas as fontes do escopo, não só a da linha.
 */
export function RetireScopeDialog({ scope, sources, onClose }: { scope: Record<string, string>; sources: string[]; onClose: () => void }) {
  const queryClient = useQueryClient();
  const [reason, setReason] = useState("");
  const [evidence, setEvidence] = useState("");
  const [running, setRunning] = useState(false);
  const [error, setError] = useState("");

  async function submit() {
    setRunning(true);
    setError("");
    try {
      await retireScope(scope, reason.trim(), evidence.trim());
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
          <TextField
            autoFocus
            fullWidth
            multiline
            minRows={2}
            label="Motivo"
            helperText="Por que o escopo deixou de existir."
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
        </Stack>
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose} disabled={running}>
          Cancelar
        </Button>
        <Button variant="contained" color="warning" disabled={running || reason.trim() === "" || evidence.trim() === ""} onClick={submit}>
          {running ? "Aposentando…" : "Aposentar"}
        </Button>
      </DialogActions>
    </Dialog>
  );
}
