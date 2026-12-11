import { Chip, IconButton, Tooltip } from "@mui/material";
import { AlertTriangle, FileSearch } from "lucide-react";
import type { Fact } from "@/lib/types";
import { diverges, sourcesOf } from "@/lib/facts";
import { useOpenFacts, type FactsSection } from "./FactsPanel";

/** Estado da afirmação: observado (fonte determinística), inferido (agente) ou confirmado (uma pessoa). */
export function StateChip({ state }: { state?: string }) {
  if (!state) return null;
  const color = state === "confirmed" ? "success" : state === "inferred" ? "warning" : "default";
  const label = state === "observed" ? "observado" : state === "inferred" ? "inferido" : state === "confirmed" ? "confirmado" : state;
  return <Chip size="small" label={label} color={color} variant={state === "inferred" ? "outlined" : "filled"} sx={state === "inferred" ? { borderStyle: "dashed" } : undefined} />;
}

/**
 * Botão discreto que abre as afirmações (fontes, evidências, estado): ver a fonte é consulta secundária, então a tela
 * não lista as fontes. O ícone é uma lupa sobre um documento, com "Ver fontes" na dica; quando as fontes discordam,
 * vira o alerta em âmbar, o único sinal que fica à vista.
 */
export function FactsBadge({
  facts,
  title,
  subtitle,
  sections,
  size = "normal",
}: {
  facts: Fact[];
  title: string;
  subtitle?: string;
  sections?: FactsSection[];
  /** `dense`: menor, para caber num cartão. */
  size?: "normal" | "dense";
}) {
  const open = useOpenFacts();
  const all = sections ? sections.flatMap((s) => s.facts) : facts;
  const split = diverges(all);
  const n = sourcesOf(all).length;
  const hint = split ? `Ver fontes: as ${n} fontes discordam` : "Ver fontes";
  const Icon = split ? AlertTriangle : FileSearch;
  return (
    <Tooltip title={hint}>
      <IconButton
        size="small"
        aria-label={`${hint} de ${title}`}
        onClick={(e) => {
          e.stopPropagation();
          open({ title, subtitle, sections: sections ?? [{ facts }] });
        }}
        sx={{ p: size === "dense" ? 0.25 : 0.5, color: split ? "warning.main" : "text.disabled", "&:hover": { color: split ? "warning.dark" : "primary.main" } }}
      >
        <Icon size={size === "dense" ? 13 : 16} />
      </IconButton>
    </Tooltip>
  );
}
