import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Alert,
  Autocomplete,
  Box,
  Button,
  Chip,
  CircularProgress,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  FormControl,
  FormControlLabel,
  FormLabel,
  IconButton,
  MenuItem,
  Radio,
  RadioGroup,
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
import { Copy } from "lucide-react";
import type { ApiKey, ApiKeyCreated } from "@panorama-graph/sdk";
import { createApiKey, listApiKeys, revokeApiKey } from "@/lib/api";
import { formatDate } from "@/lib/facts";
import { useGraphQuery } from "@/lib/queries";
import type { SourcesStatus } from "@/lib/types";
import { useSession } from "@/components/AuthGate";
import { PageHeader, Section } from "@/components/Section";

const KEYS = ["api-keys"];
const DAYS = [30, 90, 180, 365];

/**
 * Chaves de API de serviço, geradas na instância, para adaptadores, pipelines e scripts que não têm um token do
 * provedor. Só quem administra (ADMIN_USERS) vê esta tela; a API recusa os demais. O segredo aparece uma vez.
 */
export function ApiKeys() {
  const session = useSession();
  const admin = session?.admin ?? false;
  const keys = useQuery({ queryKey: KEYS, queryFn: listApiKeys, enabled: admin });
  const [creating, setCreating] = useState(false);
  const [revoking, setRevoking] = useState<ApiKey | null>(null);

  if (!admin) {
    return (
      <>
        <PageHeader title="Chaves de API" />
        <Alert severity="info">
          {session?.mode === "sso"
            ? "Só quem administra a instância (ADMIN_USERS da API) gerencia as chaves de API."
            : "As chaves de API pedem o SSO: sem ele, não há quem administre a instância."}
        </Alert>
      </>
    );
  }

  const now = Date.now();
  return (
    <>
      <PageHeader
        title="Chaves de API"
        subtitle="Para adaptadores, pipelines e scripts que gravam ou consultam o grafo."
        info="A chave vai em Authorization: Bearer (nos adaptadores, em GRAPH_TOKEN) e vale como um serviço com o nome dela: aparece assim nas cargas. Ela não decide curadoria. Nos pipelines, prefira o OIDC do CI, que não guarda segredo."
        actions={
          <Button variant="contained" onClick={() => setCreating(true)}>
            Nova chave
          </Button>
        }
      />
      <Section title="Chaves" count={keys.data?.length}>
        {keys.isLoading && <CircularProgress size={24} />}
        {keys.error && <Alert severity="error">{keys.error.message}</Alert>}
        {keys.data?.length === 0 && (
          <Typography variant="body2" color="text.secondary">
            Nenhuma chave ainda.
          </Typography>
        )}
        {keys.data && keys.data.length > 0 && (
          <Table size="small">
            <TableHead>
              <TableRow>
                <TableCell>Nome</TableCell>
                <TableCell>Pode</TableCell>
                <TableCell>Chave</TableCell>
                <TableCell>Criada</TableCell>
                <TableCell>Vence</TableCell>
                <TableCell>Último uso</TableCell>
                <TableCell />
              </TableRow>
            </TableHead>
            <TableBody>
              {keys.data.map((k) => {
                const expired = Date.parse(k.expiresAt) <= now;
                return (
                  <TableRow key={k.id} sx={k.revoked || expired ? { "& td": { color: "text.disabled" } } : undefined}>
                    <TableCell sx={{ fontWeight: 600 }}>{k.name}</TableCell>
                    <TableCell>
                      {k.access === "read" ? "consultar" : "consultar e carregar"}
                      {k.sources.length > 0 && (
                        <Stack direction="row" spacing={0.5} useFlexGap sx={{ flexWrap: "wrap", mt: 0.5 }}>
                          {k.sources.map((s) => (
                            <Chip key={s} size="small" variant="outlined" label={s} />
                          ))}
                        </Stack>
                      )}
                    </TableCell>
                    <TableCell sx={{ fontFamily: "monospace", fontSize: 13 }}>{k.hint}</TableCell>
                    <TableCell sx={{ whiteSpace: "nowrap" }}>
                      {formatDate(k.createdAt)}
                      <Typography variant="caption" color="text.secondary" component="div">
                        por {k.createdBy}
                      </Typography>
                    </TableCell>
                    <TableCell sx={{ whiteSpace: "nowrap" }}>{formatDate(k.expiresAt)}</TableCell>
                    <TableCell sx={{ whiteSpace: "nowrap" }}>{k.lastUsedAt ? formatDate(k.lastUsedAt) : "nunca"}</TableCell>
                    <TableCell align="right">
                      {k.revoked ? (
                        <Tooltip title={`${k.revoked.reason} (${formatDate(k.revoked.at)})`}>
                          <Chip size="small" variant="outlined" label={`revogada por ${k.revoked.by}`} />
                        </Tooltip>
                      ) : expired ? (
                        <Chip size="small" variant="outlined" label="vencida" />
                      ) : (
                        <Button size="small" color="warning" onClick={() => setRevoking(k)}>
                          Revogar…
                        </Button>
                      )}
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        )}
      </Section>
      {creating && <CreateDialog onClose={() => setCreating(false)} />}
      {revoking && <RevokeDialog apiKey={revoking} onClose={() => setRevoking(null)} />}
    </>
  );
}

function CreateDialog({ onClose }: { onClose: () => void }) {
  const queryClient = useQueryClient();
  // As fontes que já carregaram, como sugestão; uma fonte nova também vale.
  const sources = useGraphQuery<SourcesStatus>("sources_status", { limit: 1 });
  const [name, setName] = useState("");
  const [access, setAccess] = useState<"read" | "write">("write");
  const [only, setOnly] = useState<string[]>([]);
  const [days, setDays] = useState(90);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState("");
  const [created, setCreated] = useState<ApiKeyCreated | null>(null);

  async function submit() {
    setRunning(true);
    setError("");
    try {
      const res = await createApiKey({ name: name.trim(), access, sources: access === "write" ? only : [], expiresInDays: days });
      setCreated(res);
      await queryClient.invalidateQueries({ queryKey: KEYS });
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setRunning(false);
    }
  }

  if (created) {
    return (
      <Dialog open fullWidth maxWidth="sm">
        <DialogTitle>Chave {created.key.name} criada</DialogTitle>
        <DialogContent>
          <Stack spacing={2} sx={{ pt: 1 }}>
            <Alert severity="warning">Copie agora: a chave não aparece de novo. Se perder, revogue-a e crie outra.</Alert>
            <Stack direction="row" spacing={1} sx={{ alignItems: "center" }}>
              <TextField fullWidth value={created.secret} slotProps={{ htmlInput: { readOnly: true, style: { fontFamily: "monospace", fontSize: 13 } } }} />
              <Tooltip title="Copiar">
                <IconButton aria-label="Copiar a chave" onClick={() => void navigator.clipboard.writeText(created.secret)}>
                  <Copy size={18} />
                </IconButton>
              </Tooltip>
            </Stack>
            <Typography variant="body2" color="text.secondary">
              Nos adaptadores, ela vai em <code>GRAPH_TOKEN</code>; em qualquer cliente, em <code>Authorization: Bearer</code>. Vale até{" "}
              {formatDate(created.key.expiresAt)}.
            </Typography>
          </Stack>
        </DialogContent>
        <DialogActions>
          <Button variant="contained" onClick={onClose}>
            Já copiei
          </Button>
        </DialogActions>
      </Dialog>
    );
  }

  const known = (sources.data?.sources ?? []).map((s) => s.source);
  return (
    <Dialog open onClose={() => !running && onClose()} fullWidth maxWidth="sm">
      <DialogTitle>Nova chave de API</DialogTitle>
      <DialogContent>
        <Stack spacing={2} sx={{ pt: 1 }}>
          <TextField
            label="Nome"
            helperText="Para que serve, ex.: receptor de builds, CronJob do cluster prd. É o nome que aparece nas cargas."
            value={name}
            onChange={(e) => setName(e.target.value)}
            slotProps={{ htmlInput: { maxLength: 100 } }}
          />
          <FormControl>
            <FormLabel>Pode</FormLabel>
            <RadioGroup value={access} onChange={(e) => setAccess(e.target.value as "read" | "write")}>
              <FormControlLabel value="read" control={<Radio size="small" />} label="Consultar" />
              <FormControlLabel value="write" control={<Radio size="small" />} label="Consultar e carregar retratos" />
            </RadioGroup>
          </FormControl>
          {access === "write" && (
            <Autocomplete
              multiple
              freeSolo
              options={known}
              value={only}
              onChange={(_, v) => setOnly(v.map((s) => s.trim()).filter(Boolean))}
              renderInput={(params) => (
                <TextField
                  {...params}
                  label="Só estas fontes"
                  helperText="Vazio: qualquer fonte, e também apelidos e aposentadoria de escopo. Com fontes, a chave só carrega retratos delas."
                />
              )}
            />
          )}
          <TextField select label="Validade" value={days} onChange={(e) => setDays(Number(e.target.value))}>
            {DAYS.map((d) => (
              <MenuItem key={d} value={d}>
                {d} dias
              </MenuItem>
            ))}
          </TextField>
          {error && <Alert severity="error">{error}</Alert>}
        </Stack>
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose} disabled={running}>
          Cancelar
        </Button>
        <Button variant="contained" disabled={running || name.trim() === ""} onClick={submit}>
          {running ? "Criando…" : "Criar"}
        </Button>
      </DialogActions>
    </Dialog>
  );
}

function RevokeDialog({ apiKey, onClose }: { apiKey: ApiKey; onClose: () => void }) {
  const queryClient = useQueryClient();
  const [reason, setReason] = useState("");
  const [running, setRunning] = useState(false);
  const [error, setError] = useState("");

  async function submit() {
    setRunning(true);
    setError("");
    try {
      await revokeApiKey(apiKey.id, reason.trim());
      await queryClient.invalidateQueries({ queryKey: KEYS });
      onClose();
    } catch (e) {
      setError((e as Error).message);
      setRunning(false);
    }
  }

  return (
    <Dialog open onClose={() => !running && onClose()} fullWidth maxWidth="sm">
      <DialogTitle>Revogar a chave {apiKey.name}</DialogTitle>
      <DialogContent>
        <Stack spacing={2} sx={{ pt: 1 }}>
          <Box>
            <Typography variant="body2" color="text.secondary">
              A chave deixa de valer na hora: quem a usa passa a receber 401. A revogação fica registrada em seu nome.
            </Typography>
          </Box>
          <TextField
            fullWidth
            multiline
            minRows={2}
            label="Motivo"
            helperText="Ex.: vazou no log, o adaptador foi desligado, trocada por outra."
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            slotProps={{ htmlInput: { maxLength: 1000 } }}
          />
          {error && <Alert severity="error">{error}</Alert>}
        </Stack>
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose} disabled={running}>
          Cancelar
        </Button>
        <Button variant="contained" color="warning" disabled={running || reason.trim() === ""} onClick={submit}>
          {running ? "Revogando…" : "Revogar"}
        </Button>
      </DialogActions>
    </Dialog>
  );
}
