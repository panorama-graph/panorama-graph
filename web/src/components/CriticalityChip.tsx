import { Chip } from "@mui/material";

const COLORS: Record<string, "error" | "warning" | "default"> = { critical: "error", high: "warning" };

/** Criticidade do componente para o negócio. Sem criticidade declarada, não mostra nada. */
export function CriticalityChip({ value }: { value?: unknown }) {
  if (typeof value !== "string" || !value) return null;
  return (
    <Chip
      size="small"
      variant="outlined"
      color={COLORS[value] ?? "default"}
      label={value}
      title={`Criticidade para o negócio: ${value}`}
      sx={{ height: 20, fontSize: 11 }}
    />
  );
}
