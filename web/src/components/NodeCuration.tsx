import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { useQueryClient } from "@tanstack/react-query";
import {
  Alert,
  Button,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  Divider,
  FormControlLabel,
  Menu,
  MenuItem,
  Radio,
  RadioGroup,
  Stack,
  TextField,
} from "@mui/material";
import { ChevronDown } from "lucide-react";
import { addAlias, mergeNodes } from "@/lib/api";
import { displayName, NODE_TYPES, nodePath, typeLabel } from "@/lib/nodes";
import { useTo } from "@/lib/nav";
import { NodePicker } from "./NodePicker";
import { RetireNodeDialog } from "./RetireScope";

/** O nó cuja identidade se corrige: a chave, o tipo e o nome para mostrar. */
export type IdentityNode = { key: string; type: string; name?: string | null; referenced?: boolean };

/**
 * Corrige o nó, em nome de quem está na sessão: mescla com outro nó do mesmo tipo (um deles vira apelido do outro),
 * registra outra chave para ele ou, quando ele deixou de existir, aposenta os escopos que ainda o afirmam. Aparece no
 * cabeçalho de todo nó.
 */
export function CurationMenu({ node }: { node: IdentityNode }) {
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const [open, setOpen] = useState<"merge" | "alias" | "retire" | null>(null);
  const navigate = useNavigate();
  const to = useTo();
  const choose = (what: "merge" | "alias" | "retire") => {
    setAnchor(null);
    setOpen(what);
  };
  return (
    <>
      <Button size="small" variant="outlined" endIcon={<ChevronDown size={14} />} onClick={(e) => setAnchor(e.currentTarget)}>
        Curadoria
      </Button>
      <Menu anchorEl={anchor} open={anchor !== null} onClose={() => setAnchor(null)}>
        <MenuItem onClick={() => choose("merge")}>Mesclar com outro nó…</MenuItem>
        <MenuItem onClick={() => choose("alias")}>Registrar apelido…</MenuItem>
        <Divider />
        <MenuItem onClick={() => choose("retire")}>Deixou de existir…</MenuItem>
      </Menu>
      {open === "merge" && (
        <MergeDialog
          node={node}
          onClose={(into) => {
            setOpen(null);
            // Este nó deixou de existir: a página passa a ser a do nó que ficou.
            if (into && into !== node.key) navigate(to(nodePath(into)), { replace: true });
          }}
        />
      )}
      {open === "alias" && <AliasDialog node={node} onClose={() => setOpen(null)} />}
      {open === "retire" && <RetireNodeDialog node={node} onClose={() => setOpen(null)} />}
    </>
  );
}

/**
 * Mescla o nó com outro do mesmo tipo. A pessoa escolhe qual fica; o que sai deixa de existir, as relações e as afirmações
 * dele passam para o que fica, e a chave dele vira apelido. `onClose` recebe a chave do nó que ficou, se mesclou.
 */
export function MergeDialog({ node, onClose }: { node: IdentityNode; onClose: (into?: string) => void }) {
  const queryClient = useQueryClient();
  const [other, setOther] = useState("");
  const [thisLeaves, setThisLeaves] = useState(node.referenced ?? false);
  const [reason, setReason] = useState("");
  const [running, setRunning] = useState(false);
  const [error, setError] = useState("");
  const name = displayName(node);
  const otherName = other ? displayName({ key: other }) : "o outro nó";
  const [from, into] = thisLeaves ? [node.key, other] : [other, node.key];

  async function submit() {
    setRunning(true);
    setError("");
    try {
      const res = await mergeNodes(from, into, reason.trim());
      // A mescla muda o que todas as telas mostram: tudo é relido.
      await queryClient.invalidateQueries();
      onClose(res.into);
    } catch (e) {
      setError((e as Error).message);
      setRunning(false);
    }
  }

  return (
    <Dialog open onClose={() => !running && onClose()} fullWidth maxWidth="sm">
      <DialogTitle>Mesclar {name} com outro nó</DialogTitle>
      <DialogContent>
        <Stack spacing={2} sx={{ pt: 1 }}>
          <NodePicker label={`${typeLabel(node.type)} que é o mesmo`} types={[node.type]} exclude={[node.key]} value={other} onChange={setOther} width="100%" />
          <RadioGroup value={thisLeaves ? "sai" : "fica"} onChange={(e) => setThisLeaves(e.target.value === "sai")}>
            <FormControlLabel value="fica" control={<Radio size="small" />} label={`Fica ${name}; ${otherName} vira apelido dele`} />
            <FormControlLabel value="sai" control={<Radio size="small" />} label={`Fica ${otherName}; ${name} vira apelido dele`} />
          </RadioGroup>
          {other && (
            <Alert severity="info">
              <code>{from}</code> deixa de existir: as relações e as afirmações dele passam para <code>{into}</code>, e as cargas que ainda usarem a
              chave antiga caem nele. A mescla fica registrada em seu nome e não se desfaz pela tela.
            </Alert>
          )}
          {error && <Alert severity="error">{error}</Alert>}
          <TextField
            fullWidth
            multiline
            minRows={2}
            label="Motivo"
            helperText="Por que são o mesmo nó: o que você conferiu, e onde."
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            slotProps={{ htmlInput: { maxLength: 2000 } }}
          />
        </Stack>
      </DialogContent>
      <DialogActions>
        <Button onClick={() => onClose()} disabled={running}>
          Cancelar
        </Button>
        <Button variant="contained" disabled={running || !other || reason.trim() === ""} onClick={submit}>
          {running ? "Mesclando…" : "Mesclar"}
        </Button>
      </DialogActions>
    </Dialog>
  );
}

/** Registra outra chave para o nó: as cargas que a usarem caem nele. A chave não pode ser de um nó que já existe. */
function AliasDialog({ node, onClose }: { node: IdentityNode; onClose: () => void }) {
  const queryClient = useQueryClient();
  const prefix = `${NODE_TYPES[node.type]?.prefix ?? node.key.split(":")[0]}:`;
  const [alias, setAlias] = useState(prefix);
  const [reason, setReason] = useState("");
  const [running, setRunning] = useState(false);
  const [error, setError] = useState("");

  async function submit() {
    setRunning(true);
    setError("");
    try {
      await addAlias(node.key, alias.trim(), reason.trim());
      await queryClient.invalidateQueries();
      onClose();
    } catch (e) {
      setError((e as Error).message);
      setRunning(false);
    }
  }

  return (
    <Dialog open onClose={() => !running && onClose()} fullWidth maxWidth="sm">
      <DialogTitle>Registrar apelido de {displayName(node)}</DialogTitle>
      <DialogContent>
        <Stack spacing={2} sx={{ pt: 1 }}>
          <TextField
            autoFocus
            fullWidth
            label="Apelido"
            helperText="Outra chave para este nó: as cargas e as consultas que a usarem caem nele. Se a chave já é de um nó, mescle os dois."
            value={alias}
            onChange={(e) => setAlias(e.target.value)}
            slotProps={{ htmlInput: { spellCheck: false, style: { fontFamily: "monospace" } } }}
          />
          {error && <Alert severity="error">{error}</Alert>}
          <TextField
            fullWidth
            multiline
            minRows={2}
            label="Motivo"
            helperText="De onde vem a outra chave (nome antigo, outra fonte). O apelido fica registrado em seu nome."
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            slotProps={{ htmlInput: { maxLength: 2000 } }}
          />
        </Stack>
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose} disabled={running}>
          Cancelar
        </Button>
        <Button variant="contained" disabled={running || alias.trim().length <= prefix.length || reason.trim() === ""} onClick={submit}>
          {running ? "Gravando…" : "Registrar"}
        </Button>
      </DialogActions>
    </Dialog>
  );
}
