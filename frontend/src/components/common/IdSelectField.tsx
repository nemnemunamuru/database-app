/**
 * IdSelectField
 *
 * Autocomplete select for FK UUID fields.
 * Fetches the list from a given API path on mount and renders options as
 *   "<short-id>  label-text"
 * where label-text comes from the first non-id/non-null string/number field.
 */
import { useEffect, useState } from "react";
import {
  Autocomplete, TextField,
} from "@mui/material";
import api from "../../api/client";
import { FK_CONFIG } from "./fkConfig";

// ── Build a short human-readable label from a record ────────────────────────
function buildLabel(record: Record<string, unknown>, labelFields: string[]): string {
  const parts: string[] = [];
  for (const f of labelFields) {
    const v = record[f];
    if (v != null && v !== "") parts.push(String(v));
    if (parts.length >= 2) break;
  }
  return parts.join(" / ") || "—";
}

// ── Option type ───────────────────────────────────────────────────────────────
interface Option {
  id: string;
  label: string;
}

// Module-level cache to avoid redundant API calls across multiple instances
const optionsCache = new Map<string, Option[]>();

// ── Component ─────────────────────────────────────────────────────────────────
interface Props {
  fieldName: string;       // e.g. "galvano_system_id"
  value: string | null;
  onChange: (newId: string | null) => void;
  label?: string;
  disabled?: boolean;
  size?: "small" | "medium";
  /** When true, show only the UUID in the dropdown (no label text) */
  idOnly?: boolean;
}

export default function IdSelectField({
  fieldName, value, onChange, label, disabled, size = "small", idOnly = false,
}: Props) {
  const cfg = FK_CONFIG[fieldName];
  const [options, setOptions] = useState<Option[]>([]);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (!cfg) return;
    // Return cached result immediately
    if (optionsCache.has(fieldName)) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- intentional: sync from module-level cache when fieldName changes
      setOptions(optionsCache.get(fieldName)!);
      return;
    }
    setLoading(true);
    api.get<unknown[]>(cfg.apiPath)
      .then((res) => {
        const items = Array.isArray(res.data) ? res.data : (res.data as { value?: unknown[] }).value ?? [];
        const opts = (items as Record<string, unknown>[]).map((r) => ({
          id: r[cfg.pkField] as string,
          label: buildLabel(r, cfg.labelFields),
        }));
        optionsCache.set(fieldName, opts);
        setOptions(opts);
      })
      .catch(() => {})
      .finally(() => setLoading(false));
  }, [fieldName, cfg]);

  if (!cfg) {
    // Fallback: plain text field for unknown FK fields
    return (
      <TextField
        fullWidth size={size} label={label ?? fieldName}
        value={value ?? ""}
        onChange={(e) => onChange(e.target.value || null)}
        slotProps={{ htmlInput: { style: { fontFamily: "monospace", fontSize: 12 } } }}
        disabled={disabled}
      />
    );
  }

  const selected = options.find((o) => o.id === value) ?? null;

  return (
    <Autocomplete
      fullWidth
      size={size}
      disabled={disabled}
      loading={loading}
      options={options}
      value={selected}
      getOptionLabel={(o) => idOnly ? o.id : `${o.id.slice(0, 8)}…  ${o.label}`}
      isOptionEqualToValue={(a, b) => a.id === b.id}
      onChange={(_, newVal) => onChange(newVal?.id ?? null)}
      renderInput={(params) => (
        <TextField
          {...params}
          label={label ?? fieldName}
          placeholder="Select or leave blank"
        />
      )}
      noOptionsText="No options"
      clearOnEscape
      slotProps={{ popper: { disablePortal: true } }}
    />
  );
}
