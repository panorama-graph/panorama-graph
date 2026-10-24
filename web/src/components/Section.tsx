import type { ReactNode } from "react";
import { Box, IconButton, Paper, Stack, Tooltip, Typography } from "@mui/material";
import { Info } from "lucide-react";

/** A explicação longa de um título, num ícone: aparece ao passar o mouse, ou ao tocar. */
export function InfoTip({ children }: { children: ReactNode }) {
  return (
    <Tooltip title={children} enterTouchDelay={0} leaveTouchDelay={6000} arrow>
      <IconButton size="small" aria-label="Mais informações" sx={{ color: "text.secondary", p: 0.25, ml: 0.5, verticalAlign: "middle" }}>
        <Info size={16} />
      </IconButton>
    </Tooltip>
  );
}

/** Bloco com título, contagem opcional, explicação no ícone (`info`) e ações à direita. */
export function Section({
  title,
  info,
  count,
  actions,
  children,
}: {
  title: string;
  info?: ReactNode;
  count?: number;
  actions?: ReactNode;
  children: ReactNode;
}) {
  return (
    <Paper variant="outlined" sx={{ p: 2, mb: 2 }}>
      <Stack direction="row" spacing={1} sx={{ alignItems: "center", mb: 1.5 }}>
        <Typography variant="subtitle1" sx={{ fontWeight: 600, flex: 1 }}>
          {title}
          {count !== undefined && (
            <Typography component="span" variant="body2" color="text.secondary" sx={{ ml: 1 }}>
              {count}
            </Typography>
          )}
          {info && <InfoTip>{info}</InfoTip>}
        </Typography>
        {actions}
      </Stack>
      <Box sx={{ overflowX: "auto" }}>{children}</Box>
    </Paper>
  );
}

/** Título de página: tipo, nome e a chave. O subtítulo é curto; a explicação longa vai em `info`, no ícone. */
export function PageHeader({
  overline,
  title,
  subtitle,
  info,
  actions,
}: {
  overline?: string;
  title: string;
  subtitle?: ReactNode;
  info?: ReactNode;
  actions?: ReactNode;
}) {
  return (
    <Stack direction={{ xs: "column", sm: "row" }} spacing={1} sx={{ alignItems: { sm: "flex-end" }, mb: 2 }}>
      <Box sx={{ flex: 1, minWidth: 0 }}>
        {overline && (
          <Typography variant="overline" color="text.secondary">
            {overline}
          </Typography>
        )}
        <Typography variant="h5" sx={{ fontWeight: 600, wordBreak: "break-word" }}>
          {title}
          {info && <InfoTip>{info}</InfoTip>}
        </Typography>
        {subtitle && (
          <Typography variant="body2" color="text.secondary" component="div" sx={{ wordBreak: "break-all" }}>
            {subtitle}
          </Typography>
        )}
      </Box>
      {actions}
    </Stack>
  );
}
