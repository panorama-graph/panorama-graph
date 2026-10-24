import { Typography } from "@mui/material";
import type { LoadCounts as LoadCountsT } from "@/lib/types";

const OUTCOMES: [keyof NonNullable<LoadCountsT["nodes"]>, string][] = [
  ["created", "novos"],
  ["updated", "alterados"],
  ["unchanged", "iguais"],
  ["stale", "sumiram"],
];

/** Contagens de uma carga: nós e relações novos, alterados, iguais e que sumiram. */
export function LoadCounts({ counts }: { counts: LoadCountsT }) {
  const part = (label: string, c?: LoadCountsT["nodes"]) => {
    if (!c) return null;
    const items = OUTCOMES.filter(([k]) => (c[k] ?? 0) > 0).map(([k, l]) => `${c[k]} ${l}`);
    return `${label}: ${items.length > 0 ? items.join(", ") : "nada"}`;
  };
  const text = [part("nós", counts.nodes), part("relações", counts.relations), counts.referenced ? `${counts.referenced} referenciados` : null]
    .filter(Boolean)
    .join(" · ");
  const lostSomething = (counts.nodes?.stale ?? 0) + (counts.relations?.stale ?? 0) > 0;
  return (
    <Typography variant="body2" sx={{ color: lostSomething ? "warning.dark" : "text.primary", fontSize: 13 }}>
      {text || "—"}
    </Typography>
  );
}
