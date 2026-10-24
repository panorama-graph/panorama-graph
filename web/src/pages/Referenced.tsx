import { useState } from "react";
import { Button, MenuItem, TextField } from "@mui/material";
import { useGraphQuery } from "@/lib/queries";
import type { FoundNode, NodesFind } from "@/lib/types";
import { NODE_TYPES } from "@/lib/nodes";
import { useUrlParam } from "@/lib/nav";
import { QueryView } from "@/components/QueryView";
import { PageHeader, Section } from "@/components/Section";
import { MergeDialog } from "@/components/NodeCuration";
import { NodeTable } from "./Search";

/**
 * Nós que nenhuma fonte declarou: existem só porque alguma relação aponta para eles. Normal para bibliotecas e
 * tecnologias citadas; num componente ou API, costuma ser apelido faltando ou fonte que ainda não publica. Daqui se mescla
 * o nó com o que ele deveria ser, e a chave dele vira apelido.
 */
export function Referenced() {
  const [type, setType] = useUrlParam("tipo");
  const query = useGraphQuery<NodesFind>("nodes_find", { referencedOnly: true, types: type ? [type] : undefined, limit: 500 });
  const [merging, setMerging] = useState<FoundNode | null>(null);
  return (
    <>
      <PageHeader
        title="Nós referenciados"
        subtitle="Citados em relações, sem fonte que declare que existem."
        info="Num componente ou numa API, costuma indicar um apelido faltando ou uma fonte que ainda não publica. Se for o mesmo que outro nó, use Mesclar: a chave dele vira apelido do outro."
        actions={
          <TextField select size="small" label="Tipo" value={type} onChange={(e) => setType(e.target.value)} sx={{ width: 200 }}>
            <MenuItem value="">Todos</MenuItem>
            {Object.entries(NODE_TYPES).map(([t, spec]) => (
              <MenuItem key={t} value={t}>
                {spec.label}
              </MenuItem>
            ))}
          </TextField>
        }
      />
      <QueryView query={query}>
        {(data) => (
          <Section title="Nós" count={data.count}>
            <NodeTable
              nodes={data.nodes}
              truncated={data.truncated}
              empty="Nenhum nó só referenciado."
              action={(n) => (
                <Button size="small" onClick={() => setMerging(n)}>
                  Mesclar…
                </Button>
              )}
            />
          </Section>
        )}
      </QueryView>
      {merging && <MergeDialog node={{ ...merging, referenced: true }} onClose={() => setMerging(null)} />}
    </>
  );
}
