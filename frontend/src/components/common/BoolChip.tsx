import { Chip } from "@mui/material";

export const BoolChip = ({ v }: { v: boolean | null | undefined }) =>
  v == null ? <>—</> : (
    <Chip
      label={v ? "Yes" : "No"}
      size="small"
      color={v ? "error" : "success"}
      variant="outlined"
      sx={{ height: 16, fontSize: 10, "& .MuiChip-label": { px: 0.5 } }}
    />
  );
