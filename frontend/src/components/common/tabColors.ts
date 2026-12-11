import { lighten } from "@mui/material/styles";

/**
 * Low-luminance accent colors (e.g. browns, blue-greys) picked for contrast on a
 * light background become hard to read on the dark theme's near-black surfaces,
 * especially once dimmed for non-selected tab states. Lighten them in dark mode.
 */
export function tabAccentColor(hex: string, mode: "light" | "dark"): string {
  return mode === "dark" ? lighten(hex, 0.45) : hex;
}
