import { useMemo } from "react";
import { Alert, Stack } from "@mui/material";
import { useGraphQuery } from "@/lib/queries";
import type { Overview as OverviewT } from "@/lib/types";
import { overviewGraph } from "@/lib/graphLayout";
import { useUrlParam } from "@/lib/nav";
import { QueryView } from "@/components/QueryView";
import { PageHeader, Section } from "@/components/Section";
import { GraphView } from "@/components/GraphView";
import { GraphLayers, useLayers } from "@/components/GraphLayers";
import { NodePicker } from "@/components/NodePicker";

/** A arquitetura numa tela: os componentes e as dependências em grafo, com as camadas de recursos. */
export function Overview() {
  const [domain, setDomain] = useUrlParam("dominio");
  const [team, setTeam] = useUrlParam("time");
  const [environment, setEnvironment] = useUrlParam("ambiente");
  const query = useGraphQuery<OverviewT>("architecture_overview", { domain, team, environment });

  return (
    <>
      <PageHeader
        title="Visão geral"
        subtitle="Componentes e o que eles usam."
        info="APIs, tópicos e, nas camadas, bancos, cache e mensageria. Com um ambiente, só os recursos dele, e cada componente na versão implantada ali. Clique numa seta para ver quem afirmou."
        actions={
          <Stack direction="row" spacing={1} useFlexGap sx={{ flexWrap: "wrap" }}>
            <NodePicker label="Domínio" types={["Domain"]} value={domain} onChange={setDomain} width={220} />
            <NodePicker label="Time" types={["Group"]} value={team} onChange={setTeam} width={240} />
            <NodePicker label="Ambiente" types={["Environment"]} value={environment} onChange={setEnvironment} width={180} />
          </Stack>
        }
      />
      <QueryView query={query}>{(data) => <OverviewGraph data={data} />}</QueryView>
    </>
  );
}

function OverviewGraph({ data }: { data: OverviewT }) {
  const [layers, toggle] = useLayers();
  const { nodes, edges, groups } = useMemo(() => overviewGraph(data, layers), [data, layers]);
  return (
    <Section title="Componentes e dependências" count={data.components.length}>
      {data.truncated && (
        <Alert severity="warning" sx={{ mb: 2 }}>
          Visão incompleta: há mais componentes do que os {data.components.length} mostrados. Filtre por domínio ou time para ver os que faltam.
        </Alert>
      )}
      <GraphLayers layers={layers} onToggle={toggle} />
      <GraphView nodes={nodes} edges={edges} groups={groups} height={Math.min(720, 160 + nodes.length * 50)} />
    </Section>
  );
}
