import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import ReactFlow, {
  Background,
  BaseEdge,
  Controls,
  EdgeLabelRenderer,
  Handle,
  MarkerType,
  Position,
  type Edge as FlowEdge,
  type EdgeProps,
  type Node as FlowNode,
  type NodeProps,
} from "reactflow";
import { Box, Button, Dialog, DialogActions, DialogContent, DialogTitle, Stack, Typography, alpha, useTheme } from "@mui/material";
import { ArrowRight } from "lucide-react";
import type { DomainMap, DomainMapItem, DomainMapLink } from "@/lib/types";
import { BLOCK, curvedPath, itemLevel, itemName, linkHint, linkLabel, mapLayout, mapSelection, type Direction, type MapBlock } from "@/lib/domainMap";
import { displayName, nodePath } from "@/lib/nodes";
import { useTo } from "@/lib/nav";
import { NodeLink } from "./NodeLink";

const VIA_LABEL: Record<string, string> = { CONSUMES: "API", CALLS: "endpoint", SUBSCRIBES: "evento" };

/** Com até tantas setas, todas mostram o número; acima, só as do bloco sob o mouse. */
const LABELS_UP_TO = 12;

/** Acima de tantas setas, nenhuma aparece até o mouse passar num bloco: os blocos mostram quantas entram e saem. */
const CROWDED = 60;

/** As alças ficam no centro do bloco: a seta é desenhada de centro a centro e cortada na borda (`curvedPath`). */
const centerHandle = { left: "50%", top: "50%", opacity: 0, pointerEvents: "none" as const };

type BlockData = MapBlock & { dim: boolean; level?: string };

/** Um bloco: domínio, componente ou os sem domínio. O de fora do recorte tem a borda tracejada. */
function BlockNode({ data }: NodeProps<BlockData>) {
  const theme = useTheme();
  const { item } = data;
  const color = item.type === "Domain" ? theme.palette.primary.main : item.type === "Component" ? "#475569" : theme.palette.text.disabled;
  return (
    <Box
      title={item.type === "Domain" ? `${data.level ?? "Domínio"} ${data.name}, ${item.components} componentes: clique para ver o que está dentro` : item.type === "Component" ? `${data.name}: clique para abrir` : data.name}
      sx={{
        width: BLOCK.width,
        height: BLOCK.height,
        px: 1.25,
        display: "flex",
        flexDirection: "column",
        justifyContent: "center",
        border: 2,
        borderStyle: item.outside || item.type === "Unassigned" ? "dashed" : "solid",
        borderColor: alpha(color, item.outside ? 0.6 : 1),
        borderRadius: item.type === "Domain" ? 2 : 1,
        bgcolor: item.outside ? "background.paper" : alpha(color, 0.06),
        backgroundClip: "padding-box",
        cursor: item.type === "Unassigned" ? "default" : "pointer",
        opacity: data.dim ? 0.3 : 1,
        transition: "opacity 120ms",
      }}
    >
      <Handle type="target" position={Position.Top} style={centerHandle} />
      <Typography sx={{ fontSize: 13, fontWeight: 600, lineHeight: 1.2 }} noWrap>
        {data.name}
      </Typography>
      <Typography sx={{ fontSize: 11, color: "text.secondary" }} noWrap>
        {data.caption}
      </Typography>
      <Handle type="source" position={Position.Top} style={centerHandle} />
    </Box>
  );
}

/** O contorno do domínio do recorte, atrás dos blocos de dentro. */
function ContourNode({ data }: NodeProps<{ name: string; level?: string; width: number; height: number }>) {
  const theme = useTheme();
  return (
    <Box
      sx={{
        width: data.width,
        height: data.height,
        border: 1.5,
        borderStyle: "dashed",
        borderColor: alpha(theme.palette.primary.main, 0.5),
        borderRadius: 2,
        bgcolor: alpha(theme.palette.primary.main, 0.03),
        pointerEvents: "none",
      }}
    >
      <Typography variant="caption" sx={{ display: "inline-block", px: 1.25, pt: 0.5, fontWeight: 600, color: "text.secondary" }}>
        {data.name}
        {data.level && (
          <Box component="span" sx={{ fontWeight: 400, ml: 0.75 }}>
            {data.level.toLowerCase()}
          </Box>
        )}
      </Typography>
    </Box>
  );
}

type LinkData = { link: DomainMapLink; from: { x: number; y: number }; to: { x: number; y: number }; showLabel: boolean; onOpen: (l: DomainMapLink) => void; hold: () => void; release: () => void };

/** Seta entre blocos, curva, com o número de dependências no meio; o número abre a lista dos pares. */
function CountEdge({ id, markerEnd, style, data }: EdgeProps<LinkData>) {
  if (!data) return null;
  const { path, mid } = curvedPath(data.from, data.to);
  return (
    <>
      <BaseEdge id={id} path={path} markerEnd={markerEnd} style={style} interactionWidth={14} />
      {data.showLabel && (
        <EdgeLabelRenderer>
          <Box
            className="nodrag nopan"
            title={linkHint(data.link)}
            onMouseEnter={data.hold}
            onMouseLeave={data.release}
            onClick={(e) => {
              e.stopPropagation();
              data.onOpen(data.link);
            }}
            sx={{
              position: "absolute",
              transform: `translate(-50%, -50%) translate(${mid.x}px, ${mid.y}px)`,
              pointerEvents: "all",
              fontSize: 11,
              whiteSpace: "nowrap",
              cursor: "pointer",
              bgcolor: "rgba(255,255,255,0.92)",
              border: 1,
              borderColor: "divider",
              borderRadius: 0.5,
              px: 0.5,
              fontWeight: 600,
              "&:hover": { textDecoration: "underline" },
            }}
          >
            {linkLabel(data.link)}
          </Box>
        </EdgeLabelRenderer>
      )}
    </>
  );
}

const nodeTypes = { block: BlockNode, contour: ContourNode };
const edgeTypes = { count: CountEdge };

/**
 * O mapa de domínios: os blocos do recorte e as dependências contadas entre eles. Os de dentro ficam num círculo ou
 * numa grade (num recorte, dentro do contorno); de fora, à esquerda quem depende do recorte e à direita de quem ele
 * depende. A seta é mais grossa quanto mais dependências; dentro de um recorte, as internas ficam mais claras. Passar
 * o mouse num bloco destaca as setas dele e mostra os números. Clicar num domínio entra nele (`onEnter`); num
 * componente, abre a página dele; na seta, a lista dos pares, cada um com a página onde estão as afirmações.
 */
export function DomainMapView({ map, direction, onEnter }: { map: DomainMap; direction: Direction; onEnter: (domain: string) => void }) {
  const navigate = useNavigate();
  const to = useTo();
  const [hover, setHover] = useState<string | null>(null);
  // Com o mouse num bloco, as setas dele sobem e cobrem parte do bloco: sair do bloco para uma seta (ou o número dela)
  // não pode limpar o destaque, senão a seta some, o mouse volta ao bloco e tudo pisca. A saída espera um instante e a
  // entrada numa seta ou num número cancela a espera.
  const leaving = useRef<ReturnType<typeof setTimeout>>();
  const hold = useCallback(() => clearTimeout(leaving.current), []);
  const release = useCallback(() => {
    clearTimeout(leaving.current);
    leaving.current = setTimeout(() => setHover(null), 150);
  }, []);
  const enter = useCallback((key: string | null) => {
    clearTimeout(leaving.current);
    setHover(key);
  }, []);
  useEffect(() => () => clearTimeout(leaving.current), []);
  const [open, setOpen] = useState<DomainMapLink | null>(null);

  const { blocks, links } = useMemo(() => mapSelection(map, direction), [map, direction]);
  const items = useMemo(() => new Map(blocks.map((b) => [b.key, b.item])), [blocks]);
  const { positions, contour } = useMemo(() => mapLayout(blocks.map((b) => b.item), [...links.values()], Boolean(map.focus)), [blocks, links, map.focus]);
  const max = Math.max(1, ...[...links.values()].map((l) => l.dependencies));
  const neighbours = useMemo(() => {
    if (!hover) return null;
    return new Set([hover, ...[...links.values()].flatMap((l) => (l.from === hover ? [l.to] : l.to === hover ? [l.from] : []))]);
  }, [hover, links]);
  const focusLevel = map.focus ? map.levels.find((l) => l.level === map.focus!.level)?.name : undefined;
  const center = (key: string) => {
    const p = positions.get(key)!;
    return { x: p.x + BLOCK.width / 2, y: p.y + BLOCK.height / 2 };
  };

  // Num recorte, com todas as direções, as setas de dentro só aparecem com o mouse num bloco: com elas, as de entrada e
  // de saída se perdem.
  const internal = (l: DomainMapLink) => Boolean(map.focus) && !items.get(l.from)?.outside && !items.get(l.to)?.outside;
  const hideInternal = Boolean(map.focus) && direction === "" && [...links.values()].some((l) => !internal(l)) && links.size > LABELS_UP_TO;
  const visible = [...links.entries()].filter(([, l]) => !hideInternal || !internal(l));
  const crowded = visible.length > CROWDED;
  const shown = [...links.entries()].filter(
    ([, l]) => (hover && (l.from === hover || l.to === hover)) || (!crowded && (!hideInternal || !internal(l))),
  );
  const flowNodes: FlowNode[] = [
    ...(contour && map.focus
      ? [
          {
            id: "contorno",
            type: "contour",
            position: { x: contour.x, y: contour.y },
            data: { name: displayName(map.focus), level: focusLevel, width: contour.width, height: contour.height },
            zIndex: -2,
            selectable: false,
            focusable: false,
            style: { pointerEvents: "none" as const },
          },
        ]
      : []),
    ...blocks.map((b) => ({
      id: b.key,
      type: "block",
      position: { x: positions.get(b.key)!.x, y: positions.get(b.key)!.y },
      data: {
        ...b,
        ...(crowded ? { caption: `${b.caption} · ${flowOf(b.key, [...links.values()])}` } : {}),
        level: itemLevel(b.item, map.levels),
        dim: neighbours !== null && !neighbours.has(b.key),
      },
    })),
  ];
  const flowEdges: FlowEdge<LinkData>[] = shown.map(([id, link]) => {
    const touches = !hover || link.from === hover || link.to === hover;
    const opacity = !touches ? 0.08 : hover ? 0.95 : 0.6;
    const width = 1 + 5 * Math.sqrt(link.dependencies / max);
    return {
      id,
      source: link.from,
      target: link.to,
      type: "count",
      // As do bloco sob o mouse ficam acima das outras setas, mas nunca acima dos blocos: por cima, as pontas cobririam a
      // borda do bloco e o mouse sairia dele para a seta.
      zIndex: hover && touches ? 0 : -1,
      data: { link, from: center(link.from), to: center(link.to), showLabel: hover ? touches : shown.length <= LABELS_UP_TO, onOpen: setOpen, hold, release },
      // O marcador cresce com a espessura da linha: o tamanho dele compensa, para a ponta ter sempre uns 12px.
      markerEnd: { type: MarkerType.ArrowClosed, width: 12 / width + 2, height: 12 / width + 2, color: "#475569" },
      style: { strokeWidth: width, stroke: "#475569", opacity },
    };
  });

  if (blocks.length === 0) {
    return (
      <Typography variant="body2" color="text.secondary">
        Nenhuma dependência nesta direção.
      </Typography>
    );
  }

  return (
    <>
      {(crowded || hideInternal) && (
        <Typography variant="caption" color="text.secondary" sx={{ display: "block", mb: 1 }}>
          {crowded
            ? "São muitas setas: elas aparecem ao passar o mouse num bloco. Cada bloco diz quantas dependências entram nele e saem dele."
            : "As setas entre os blocos de dentro aparecem ao passar o mouse num bloco, ou em Interno."}
        </Typography>
      )}
      <Box sx={{ height: Math.min(760, 260 + blocks.length * 22), border: 1, borderColor: "divider", borderRadius: 1 }}>
        <ReactFlow
          nodes={flowNodes}
          edges={flowEdges}
          nodeTypes={nodeTypes}
          edgeTypes={edgeTypes}
          fitView
          fitViewOptions={{ maxZoom: 1, padding: 0.08 }}
          minZoom={0.05}
          nodesDraggable={false}
          nodesConnectable={false}
          proOptions={{ hideAttribution: true }}
          onNodeMouseEnter={(_, n) => enter(n.type === "block" ? n.id : null)}
          onNodeMouseLeave={release}
          onEdgeMouseEnter={hold}
          onEdgeMouseLeave={release}
          onNodeClick={(_, n) => {
            const item = items.get(n.id);
            if (item?.type === "Domain") onEnter(item.key);
            else if (item?.type === "Component") navigate(to(nodePath(item.key)));
          }}
          onEdgeClick={(_, fe) => {
            const d = fe.data as LinkData | undefined;
            if (d) setOpen(d.link);
          }}
        >
          <Background gap={20} size={1} />
          <Controls showInteractive={false} />
        </ReactFlow>
      </Box>
      {open && <LinkDialog link={open} items={items} onClose={() => setOpen(null)} />}
    </>
  );
}

/** Quantas dependências entram no bloco (de quem depende dele) e saem dele, nas ligações desenhadas. */
function flowOf(key: string, links: DomainMapLink[]): string {
  const sum = (ls: DomainMapLink[]) => ls.reduce((n, l) => n + l.dependencies, 0);
  return `${sum(links.filter((l) => l.to === key))} entram · ${sum(links.filter((l) => l.from === key))} saem`;
}

/** Os pares de componentes de uma seta, com as vias. As afirmações de cada um estão na página do componente. */
function LinkDialog({ link, items, onClose }: { link: DomainMapLink; items: Map<string, DomainMapItem>; onClose: () => void }) {
  const name = (key: string) => (items.get(key) ? itemName(items.get(key)!) : displayName({ key }));
  return (
    <Dialog open onClose={onClose} maxWidth="sm" fullWidth>
      <DialogTitle sx={{ pb: 0.5 }}>
        {name(link.from)} → {name(link.to)}
      </DialogTitle>
      <DialogContent>
        <Typography variant="body2" color="text.secondary" sx={{ mb: 1.5 }}>
          {link.dependencies === 1 ? "1 dependência" : `${link.dependencies} dependências`} entre componentes: {link.api} por API e {link.events} por evento. A seta vai de quem depende para quem é usado.
          As afirmações de cada dependência estão na página do componente.
        </Typography>
        <Stack spacing={0.75}>
          {link.pairs.map((p) => (
            <Stack key={`${p.from}->${p.to}`} direction="row" spacing={1} sx={{ alignItems: "center", flexWrap: "wrap" }}>
              <NodeLink node={{ key: p.from }} />
              <ArrowRight size={14} />
              <NodeLink node={{ key: p.to }} />
              <Typography variant="caption" color="text.secondary">
                {[...new Set(p.via.map((v) => VIA_LABEL[v] ?? v))].join(" · ")}
              </Typography>
            </Stack>
          ))}
        </Stack>
        {link.pairsTruncated && (
          <Typography variant="caption" color="text.secondary" sx={{ display: "block", mt: 1.5 }}>
            Mostrando {link.pairs.length} de {link.dependencies}. Entre no domínio para ver os demais.
          </Typography>
        )}
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose}>Fechar</Button>
      </DialogActions>
    </Dialog>
  );
}
