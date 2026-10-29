/**
 * ExpDeepEditDialog
 *
 * Opens the full nested tree of an experiment.
 * The user can expand any sub-record and edit its fields.
 * On Save, dirty nodes are written bottom-up as new records in the project DB,
 * and parent FK IDs are updated to point to the new children.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import {
  Accordion, AccordionDetails, AccordionSummary,
  Box, Button, Checkbox, Chip, CircularProgress,
  Dialog, DialogActions, DialogContent, DialogTitle,
  Divider, FormControl, FormControlLabel, Grid, InputLabel,
  MenuItem, Select, TextField, Tooltip, Typography,
} from "@mui/material";
import ExpandMoreIcon from "@mui/icons-material/ExpandMore";
import FiberNewIcon from "@mui/icons-material/FiberNew";
import EditIcon from "@mui/icons-material/Edit";
import DeleteOutlineRoundedIcon from "@mui/icons-material/DeleteOutlineRounded";
import api from "../../api/client";
import type { ProjectExperiment } from "../../api/projects";
import { projectsApi } from "../../api/projects";
import { fetchExperimentDetail, createExperiment, updateExperiment } from "../../api/experiments";
import type { Experiment } from "../../api/experiments";
import { IdPickerDialog } from "../common/IdPickerDialog";
import { columnDefsTableApi, trajectoryTypeDefsApi, dynParamsApi } from "../../api/masters";
import type { TrajectoryTypeDef } from "../../api/masters";

// Table name → main DB API path (used in main-mode record creation)
const MAIN_CREATE_PATH: Record<string, string> = {
  galvano_system:      "galvano-systems",
  ftheta:              "ftheta",
  optics:              "optics",
  laser_device:        "laser-devices",
  laser_beam:          "laser-beams",
  doe:                 "doe",
  welding_condition:   "welding-conditions",
  trajectory_set:      "trajectory-sets",
  main_trajectory:     "main-trajectories",
  line_parameter:      "line-parameters",
  sub_trajectory:      "sub-trajectories",
  wobbling_parameter:  "wobbling-parameters",
  experiment_material: "experiment-materials",
  material_state:      "material-states",
  material:            "materials",
  shielding_condition: "shielding-conditions",
  result:              "results",
  observation:         "observations",
  file:                "files",
  project:             "projects",
};

// ─────────────────────────────────────────────────────────────────────────────
// Types
// ─────────────────────────────────────────────────────────────────────────────

type FType = "string" | "number" | "boolean" | "text" | "date" | "datetime";
interface Field { key: string; label: string; type: FType; options?: string[] }

// A node in the edit tree
interface NodeDef {
  /** Unique key in the flat `nodes` map */
  key: string;
  label: string;
  table: string;
  pkField: string;
  fields: Field[];
  /** Children that this node owns (FK pointing downward) */
  children?: string[];
  /** Array nodes: this node may appear multiple times (optics rows, laser beams) */
  isArray?: boolean;
}

// ─────────────────────────────────────────────────────────────────────────────
// Node definitions (matches models.py hierarchy)
// ─────────────────────────────────────────────────────────────────────────────

const NODE_DEFS: Record<string, NodeDef> = {
  // ── galvano branch ──────────────────────────────────────────────────────
  galvano_system: {
    key: "galvano_system", label: "Galvano System",
    table: "galvano_system", pkField: "galvano_system_id",
    children: ["ftheta", "optics_group"],
    fields: [
      { key: "galvano_type",     label: "galvano_type",     type: "string" },
      { key: "serial_number",    label: "serial_number",    type: "string" },
      { key: "main_diameter_um", label: "main_diameter_um [µm]", type: "number" },
      { key: "sub_diameter_um",  label: "sub_diameter_um [µm]",  type: "number" },
      { key: "oct_diameter_um",  label: "oct_diameter_um [µm]",  type: "number" },
      { key: "remarks",          label: "remarks",          type: "text" },
    ],
  },
  ftheta: {
    key: "ftheta", label: "Ftheta",
    table: "ftheta", pkField: "ftheta_id",
    fields: [
      { key: "manufacturer",    label: "manufacturer",     type: "string" },
      { key: "model_name",      label: "model_name",       type: "string" },
      { key: "serial_number",   label: "serial_number",    type: "string" },
      { key: "ftheta_focal_mm", label: "ftheta_focal_mm",  type: "number" },
      { key: "remarks",         label: "remarks",          type: "text" },
    ],
  },
  optics_group: {
    key: "optics_group", label: "Optics rows (same optics_id)",
    table: "optics", pkField: "optics_id",
    isArray: true,
    children: ["laser_device", "doe"],
    fields: [
      { key: "optics_role",         label: "optics_role",         type: "string" },
      { key: "manufacturer",        label: "manufacturer",        type: "string" },
      { key: "collimator_focal_mm", label: "collimator_focal_mm", type: "number" },
      { key: "serial_number",       label: "serial_number",       type: "string" },
      { key: "remarks",             label: "remarks",             type: "text" },
    ],
  },
  laser_device: {
    key: "laser_device", label: "Laser Device",
    table: "laser_device", pkField: "laser_device_id",
    children: ["laser_beams"],
    fields: [
      { key: "manufacturer",  label: "manufacturer",  type: "string" },
      { key: "model_name",    label: "model_name",    type: "string" },
      { key: "serial_number", label: "serial_number", type: "string" },
      { key: "beam_structure",label: "beam_structure",type: "string" },
      { key: "remarks",       label: "remarks",       type: "text" },
    ],
  },
  laser_beams: {
    key: "laser_beams", label: "Laser Beams (same laser_beam_id)",
    table: "laser_beam", pkField: "laser_beam_id",
    isArray: true,
    fields: [
      { key: "beam_type",              label: "beam_type",              type: "string" },
      { key: "wavelength_nm",          label: "wavelength_nm",          type: "number" },
      { key: "numerical_aperture",     label: "numerical_aperture",     type: "number" },
      { key: "m2_value",               label: "m2_value",               type: "number" },
      { key: "bpp_mm_mrad",            label: "bpp_mm_mrad",            type: "number" },
      { key: "core_diameter_um",       label: "core_diameter_um [µm]",  type: "number" },
      { key: "ring_inner_diameter_um", label: "ring_inner_diameter_um", type: "number" },
      { key: "ring_outer_diameter_um", label: "ring_outer_diameter_um", type: "number" },
      { key: "remarks",                label: "remarks",                type: "text" },
    ],
  },
  doe: {
    key: "doe", label: "DOE",
    table: "doe", pkField: "doe_id",
    fields: [
      { key: "manufacturer",  label: "manufacturer",  type: "string" },
      { key: "model_name",    label: "model_name",    type: "string" },
      { key: "serial_number", label: "serial_number", type: "string" },
      { key: "profile_shape", label: "profile_shape", type: "string" },
      { key: "remarks",       label: "remarks",       type: "text" },
    ],
  },

  // ── welding branch ──────────────────────────────────────────────────────
  welding_condition: {
    key: "welding_condition", label: "Welding Condition",
    table: "welding_condition", pkField: "welding_condition_id",
    children: ["trajectory_set"],
    fields: [
      { key: "main_power_w",         label: "main_power_w [W]",     type: "number" },
      { key: "sub_power_w",          label: "sub_power_w [W]",      type: "number" },
      { key: "welding_speed_mm_s",   label: "welding_speed [mm/s]", type: "number" },
      { key: "main_focus_offset_mm", label: "main_focus_offset_mm", type: "number" },
      { key: "sub_focus_offset_mm",  label: "sub_focus_offset_mm",  type: "number" },
      { key: "remarks",              label: "remarks",              type: "text" },
    ],
  },
  trajectory_set: {
    key: "trajectory_set", label: "Trajectory Set",
    table: "trajectory_set", pkField: "trajectory_set_id",
    children: ["main_trajectory", "sub_trajectory"],
    fields: [
      { key: "trajectory_csv_path", label: "trajectory_csv_path", type: "string" },
      { key: "remarks",             label: "remarks",             type: "text" },
    ],
  },
  main_trajectory: {
    key: "main_trajectory", label: "Main Trajectory",
    table: "main_trajectory", pkField: "main_trajectory_id",
    children: ["line_parameter"],
    fields: [
      { key: "main_trajectory_type", label: "main_trajectory_type", type: "string" },
      { key: "remarks",              label: "remarks",              type: "text" },
    ],
  },
  line_parameter: {
    key: "line_parameter", label: "Line Parameter",
    table: "line_parameter", pkField: "main_trajectory_type_parameter_id",
    fields: [
      { key: "length_mm", label: "length_mm", type: "number" },
      { key: "remarks",   label: "remarks",   type: "text" },
    ],
  },
  sub_trajectory: {
    key: "sub_trajectory", label: "Sub Trajectory",
    table: "sub_trajectory", pkField: "sub_trajectory_id",
    children: ["wobbling_parameter"],
    fields: [
      { key: "sub_trajectory_type", label: "sub_trajectory_type", type: "string" },
      { key: "remarks",             label: "remarks",             type: "text" },
    ],
  },
  wobbling_parameter: {
    key: "wobbling_parameter", label: "Wobbling Parameter",
    table: "wobbling_parameter", pkField: "sub_trajectory_type_parameter_id",
    fields: [
      { key: "wobble_radius_mm",   label: "wobble_radius_mm",   type: "number" },
      { key: "wobble_frequency_hz",label: "wobble_frequency_hz",type: "number" },
      { key: "circumferential_speed",label:"circumferential_speed",type:"number"},
      { key: "remarks",            label: "remarks",            type: "text" },
    ],
  },

  // ── material branch ─────────────────────────────────────────────────────
  experiment_material: {
    key: "experiment_material", label: "Experiment Material",
    table: "experiment_material", pkField: "experiment_material_id",
    isArray: true,
    children: ["material_state"],
    fields: [
      { key: "material_role",   label: "material_role",   type: "string" },
      { key: "material_state_id", label: "material_state_id", type: "string" },
      { key: "remarks",         label: "remarks",         type: "text" },
    ],
  },
  material_state: {
    key: "material_state", label: "Material State",
    table: "material_state", pkField: "material_state_id",
    children: ["material"],
    fields: [
      { key: "thickness_mm",      label: "thickness_mm",      type: "number" },
      { key: "width_mm",          label: "width_mm",          type: "number" },
      { key: "length_mm",         label: "length_mm",         type: "number" },
      { key: "surface_condition", label: "surface_condition", type: "string" },
      { key: "remarks",           label: "remarks",           type: "text" },
    ],
  },
  material: {
    key: "material", label: "Material",
    table: "material", pkField: "material_id",
    fields: [
      { key: "material_name",          label: "material_name",          type: "string" },
      { key: "material_class",         label: "material_class",         type: "string" },
      { key: "density_kg_m3",          label: "density [kg/m³]",        type: "number" },
      { key: "thermal_conductivity_w_mk", label: "thermal_conductivity", type: "number" },
      { key: "reflectivity_1070nm",    label: "reflectivity_1070nm",    type: "number" },
      { key: "remarks",                label: "remarks",                type: "text" },
    ],
  },

  // ── leaf branches ───────────────────────────────────────────────────────
  shielding_condition: {
    key: "shielding_condition", label: "Shielding Condition",
    table: "shielding_condition", pkField: "shielding_condition_id",
    fields: [
      { key: "gas_type",           label: "gas_type",           type: "string" },
      { key: "gas_purity_percent", label: "gas_purity [%]",     type: "number" },
      { key: "gas_flow_l_min",     label: "gas_flow [L/min]",   type: "number" },
      { key: "gas_pressure_kpa",   label: "gas_pressure [kPa]", type: "number" },
      { key: "nozzle_type",        label: "nozzle_type",        type: "string" },
      { key: "nozzle_diameter_mm", label: "nozzle_diameter_mm", type: "number" },
      { key: "nozzle_distance_mm", label: "nozzle_distance_mm", type: "number" },
      { key: "nozzle_angle_deg",   label: "nozzle_angle [deg]", type: "number" },
      { key: "remarks",            label: "remarks",            type: "text" },
    ],
  },
  result: {
    key: "result", label: "Result",
    table: "result", pkField: "result_id",
    fields: [
      { key: "oct_depth_mm",           label: "oct_depth_mm",           type: "number" },
      { key: "cross_section_depth_mm", label: "cross_section_depth_mm", type: "number" },
      { key: "oct_surface_csv_path",   label: "oct_surface_csv_path",   type: "string" },
      { key: "oct_depth_csv_path",     label: "oct_depth_csv_path",     type: "string" },
      { key: "oct_result_csv_path",    label: "oct_result_csv_path",    type: "string" },
      { key: "spatter_flag",           label: "spatter_flag",           type: "boolean" },
      { key: "spatter_severity",       label: "spatter_severity",       type: "number" },
      { key: "gap_opening_flag",       label: "gap_opening_flag",       type: "boolean" },
      { key: "crack_flag",             label: "crack_flag",             type: "boolean" },
      { key: "crack_severity",         label: "crack_severity",         type: "number" },
      { key: "glass_contamination",    label: "glass_contamination",    type: "boolean" },
      { key: "surface_contamination",  label: "surface_contamination",  type: "boolean" },
      { key: "penetration_flag",       label: "penetration_flag",       type: "boolean" },
      { key: "remarks",                label: "remarks",                type: "text" },
    ],
  },
  observation: {
    key: "observation", label: "Observation",
    table: "observation", pkField: "observation_id",
    fields: [
      { key: "observer_name",        label: "observer_name",        type: "string" },
      { key: "observation_datetime", label: "observation_datetime", type: "date" },
      { key: "comment",              label: "comment",              type: "text" },
      { key: "remarks",              label: "remarks",              type: "text" },
    ],
  },
  file: {
    key: "file", label: "File",
    table: "file", pkField: "file_id",
    fields: [
      { key: "remarks", label: "remarks", type: "text" },
    ],
  },
  project: {
    key: "project", label: "Project",
    table: "project", pkField: "project_id",
    fields: [
      { key: "project_name", label: "project_name", type: "string" },
    ],
  },
};

// Top-level branches from Experiment (key → fkField in ProjectExperiment)
const TOP_BRANCHES: Array<{ nodeKey: string; expFk: keyof ProjectExperiment }> = [
  { nodeKey: "galvano_system",      expFk: "galvano_system_id" },
  { nodeKey: "welding_condition",   expFk: "welding_condition_id" },
  { nodeKey: "experiment_material", expFk: "experiment_material_id" },
  { nodeKey: "shielding_condition", expFk: "shielding_condition_id" },
  { nodeKey: "result",              expFk: "result_id" },
  { nodeKey: "observation",         expFk: "observation_id" },
  { nodeKey: "file",                expFk: "file_id" },
  { nodeKey: "project",             expFk: "project_id" },
];

// Sub-node → parent FK mapping (used to change a child's referenced record)
const SUB_NODE_PARENT: Record<string, { parentKey: string; fkField: string }> = {
  ftheta:             { parentKey: "galvano_system",      fkField: "ftheta_id" },
  trajectory_set:     { parentKey: "welding_condition",   fkField: "trajectory_set_id" },
  main_trajectory:    { parentKey: "trajectory_set",      fkField: "main_trajectory_id" },
  line_parameter:     { parentKey: "main_trajectory",     fkField: "main_trajectory_parameter_id" },
  sub_trajectory:     { parentKey: "trajectory_set",      fkField: "sub_trajectory_id" },
  wobbling_parameter: { parentKey: "sub_trajectory",      fkField: "sub_trajectory_parameter_id" },
  material_state:     { parentKey: "experiment_material", fkField: "material_state_id" },
  material:           { parentKey: "material_state",      fkField: "material_id" },
};

// ─────────────────────────────────────────────────────────────────────────────
// Node state (keyed by nodeKey, or nodeKey+"_"+index for array rows)
// ─────────────────────────────────────────────────────────────────────────────
interface NodeState {
  expanded: boolean;
  loading: boolean;
  /** original data from main DB (or empty) */
  original: Record<string, unknown>;
  /** edited copy */
  data: Record<string, unknown>;
  dirty: boolean;
  /** for array nodes: all rows */
  rows?: Array<{ original: Record<string, unknown>; data: Record<string, unknown>; dirty: boolean; nestedDirty?: boolean; isNew?: boolean }>;
}

// ─────────────────────────────────────────────────────────────────────────────
// Helper: render a field grid
// ─────────────────────────────────────────────────────────────────────────────
function FieldGrid({
  fields,
  data,
  onChange,
  readOnly = false,
}: {
  fields: Field[];
  data: Record<string, unknown>;
  onChange: (key: string, val: unknown) => void;
  readOnly?: boolean;
}) {
  return (
    <Grid container spacing={1.5}>
      {fields.map((f) => {
        const raw = data[f.key];
        if (f.type === "boolean") {
          return (
            <Grid size={{ xs: 12, sm: 6 }} key={f.key}>
              <FormControlLabel
                control={
                  <Checkbox size="small" checked={!!raw} disabled={readOnly}
                    onChange={(e) => onChange(f.key, e.target.checked)} />
                }
                label={<Typography variant="body2">{f.label}</Typography>}
              />
            </Grid>
          );
        }
        if (f.type === "date" || f.type === "datetime") {
          const isDatetime = f.type === "datetime";
          const rawStr = raw != null ? String(raw) : "";
          let inputVal = "";
          if (rawStr) {
            const base = rawStr.slice(0, 10).replace(/\//g, "-");
            if (isDatetime) {
              const time = rawStr.length >= 16 ? rawStr.slice(11, 16).replace(/\//g, ":") : "00:00";
              inputVal = `${base}T${time}`;
            } else {
              inputVal = base;
            }
          }
          return (
            <Grid size={{ xs: 12, sm: 6 }} key={f.key}>
              <TextField
                fullWidth size="small" label={f.label}
                type={isDatetime ? "datetime-local" : "date"}
                value={inputVal}
                InputLabelProps={{ shrink: true }}
                InputProps={{ readOnly }}
                onChange={(e) => {
                  if (readOnly) return;
                  const v = e.target.value;
                  if (!v) { onChange(f.key, null); return; }
                  if (isDatetime) {
                    const [datePart, timePart = "00:00"] = v.split("T");
                    onChange(f.key, datePart.replace(/-/g, "/") + " " + (timePart.length === 5 ? timePart + ":00" : timePart));
                  } else {
                    onChange(f.key, v.replace(/-/g, "/"));
                  }
                }}
              />
            </Grid>
          );
        }
        if (f.options && f.options.length > 0) {
          return (
            <Grid size={{ xs: 12, sm: 6 }} key={f.key}>
              <FormControl fullWidth size="small">
                <InputLabel>{f.label}</InputLabel>
                <Select
                  label={f.label}
                  value={raw != null ? String(raw) : ""}
                  disabled={readOnly}
                  onChange={(e) => onChange(f.key, e.target.value || null)}
                >
                  <MenuItem value=""><em>—</em></MenuItem>
                  {f.options.map((opt) => (
                    <MenuItem key={opt} value={opt}>{opt}</MenuItem>
                  ))}
                </Select>
              </FormControl>
            </Grid>
          );
        }
        return (
          <Grid size={{ xs: 12, sm: f.type === "text" ? 12 : 6 }} key={f.key}>
            <TextField
              fullWidth size="small" label={f.label}
              type={f.type === "number" ? "number" : "text"}
              multiline={f.type === "text"} rows={f.type === "text" ? 2 : undefined}
              value={raw != null ? String(raw) : ""}
              InputProps={{ readOnly }}
              onChange={(e) => {
                if (readOnly) return;
                const v = f.type === "number"
                  ? (e.target.value === "" ? null : parseFloat(e.target.value))
                  : (e.target.value || null);
                onChange(f.key, v);
              }}
            />
          </Grid>
        );
      })}
    </Grid>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// Props
// ─────────────────────────────────────────────────────────────────────────────
interface Props {
  open: boolean;
  initial: Partial<ProjectExperiment>;
  title: string;
  saving: boolean;
  /** If absent, the dialog operates in main-DB mode (no project) */
  projectId?: string;
  onClose: () => void;
  /** Called after save in project mode */
  onSubmit?: (data: Partial<ProjectExperiment>) => void;
  /** Called after save in main-DB mode */
  onSaved?: () => void;
}

// ─────────────────────────────────────────────────────────────────────────────
// Main component
// ─────────────────────────────────────────────────────────────────────────────
export default function ExpDeepEditDialog({ open, initial, title, saving, projectId, onClose, onSubmit, onSaved }: Props) {
  const [form, setForm] = useState<Partial<ProjectExperiment>>(initial);
  const [nodes, setNodes] = useState<Record<string, NodeState>>({});
  const [submitting, setSubmitting] = useState(false);

  // Dynamic extra fields and candidates from Settings / column_defs
  // keyed by nodeKey in NODE_DEFS
  const [extraFieldsByNode, setExtraFieldsByNode] = useState<Record<string, Field[]>>({});
  const [candidatesByNode, setCandidatesByNode]   = useState<Record<string, Record<string, string[]>>>({});
  const [trajectoryTypeDefs, setTrajectoryTypeDefs] = useState<TrajectoryTypeDef[]>([]);
  const trajectoryTypeDefsRef = useRef<TrajectoryTypeDef[]>([]);
  useEffect(() => { trajectoryTypeDefsRef.current = trajectoryTypeDefs; }, [trajectoryTypeDefs]);

  const deriveFieldType = (dt: string): FType => {
    if (dt === "boolean") return "boolean";
    if (dt === "float" || dt === "numeric" || dt === "integer" || dt === "int") return "number";
    if (dt === "date") return "date";
    if (dt === "datetime") return "datetime";
    if (dt === "text") return "text";
    return "string";
  };

  // Parse "label;;#color|label2" → string[]
  const parseCandidateLabels = (raw: string): string[] => {
    if (!raw) return [];
    const parts = raw.includes("|") ? raw.split("|") : raw.split("/");
    return parts.map(p => { const idx = p.indexOf(";;"); return idx >= 0 ? p.slice(0, idx).trim() : p.trim(); }).filter(Boolean);
  };

  // Load column defs for all tables and populate extraFieldsByNode + candidatesByNode
  const loadExtraFields = useCallback(async () => {
    // Build unique table-name → [nodeKeys] mapping (uppercase for API)
    const tableToNodes: Record<string, string[]> = {};
    for (const [nodeKey, def] of Object.entries(NODE_DEFS)) {
      const t = def.table.toUpperCase();
      (tableToNodes[t] ??= []).push(nodeKey);
    }
    const tables = Object.keys(tableToNodes);
    try {
      const results = await Promise.all(
        tables.map(t => columnDefsTableApi(t).list().catch(() => ({ data: [] as any[] })))
      );
      const extraByNode: Record<string, Field[]> = {};
      const candsByNode: Record<string, Record<string, string[]>> = {};
      results.forEach((res, i) => {
        const tableName = tables[i];
        const nodeKeys = tableToNodes[tableName];
        const rows = (res.data ?? []) as any[];
        for (const nodeKey of nodeKeys) {
          const def = NODE_DEFS[nodeKey];
          const existingKeys = new Set(def.fields.map(f => f.key));
          const candidates: Record<string, string[]> = {};
          const extra: Field[] = [];
          for (const row of rows) {
            if (row.candidates) {
              const labels = parseCandidateLabels(String(row.candidates));
              if (labels.length) candidates[row.column_name] = labels;
            }
            if (!existingKeys.has(row.column_name) && row.is_id !== "pk" && row.is_id !== "fk") {
              extra.push({
                key: row.column_name,
                label: row.column_name,
                type: deriveFieldType(row.data_type ?? "string"),
                options: row.candidates ? parseCandidateLabels(String(row.candidates)) : undefined,
              });
            }
          }
          extraByNode[nodeKey] = extra;
          candsByNode[nodeKey] = candidates;
        }
      });
      setExtraFieldsByNode(extraByNode);
      setCandidatesByNode(candsByNode);

      // Load trajectory type defs and register dynamic nodes
      try {
        const tdRes = await trajectoryTypeDefsApi.list();
        const tdefs = tdRes.data;
        setTrajectoryTypeDefs(tdefs);
        for (const td of tdefs) {
          const nodeKey = td.param_table; // e.g. "line_parameter", "circle_parameter"
          if (!NODE_DEFS[nodeKey]) {
            // Register dynamic node def
            const slug = td.param_table.replace(/_/g, "-");
            const tableUpper = td.param_table.toUpperCase();
            // Load fields from column_defs for this param table
            const fieldRes = await columnDefsTableApi(tableUpper).list().catch(() => ({ data: [] as any[] }));
            const dynFields: Field[] = (fieldRes.data as any[])
              .filter(c => c.is_id !== "pk" && c.is_id !== "fk")
              .map(c => ({
                key: c.column_name,
                label: c.column_name + (c.unit ? ` [${c.unit}]` : ""),
                type: deriveFieldType(c.data_type ?? "string"),
                options: c.candidates ? parseCandidateLabels(String(c.candidates)) : undefined,
              }));
            NODE_DEFS[nodeKey] = {
              key: nodeKey, label: `${td.type_name} Parameter`,
              table: td.param_table, pkField: td.pk_col,
              fields: dynFields,
            };
            // Register in SUB_NODE_PARENT
            const parentKey = td.parent === "main" ? "main_trajectory" : "sub_trajectory";
            const fkField   = td.parent === "main" ? "main_trajectory_parameter_id" : "sub_trajectory_parameter_id";
            SUB_NODE_PARENT[nodeKey] = { parentKey, fkField };
            // Register in MAIN_CREATE_PATH (for main-DB record creation)
            MAIN_CREATE_PATH[nodeKey] = `dyn-params/${slug}`;
          }
        }
      } catch { /* ignore */ }
    } catch { /* ignore */ }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Merge static NODE_DEF fields with candidates (for select dropdowns) + extra fields
  const getNodeFields = useCallback((nodeKey: string): Field[] => {
    const def = NODE_DEFS[nodeKey];
    if (!def) return [];
    const cands = candidatesByNode[nodeKey] ?? {};
    const staticFields = def.fields.map(f => ({
      ...f,
      options: cands[f.key]?.length ? cands[f.key] : f.options,
    }));
    return [...staticFields, ...(extraFieldsByNode[nodeKey] ?? [])];
  }, [extraFieldsByNode, candidatesByNode]);

  // Picker dialog state: which fieldName is being picked (null = closed)
  const [pickerField, setPickerField] = useState<string | null>(null);
  const [pickerApiPath, setPickerApiPath] = useState<string | undefined>();
  // Callback to call when picker applies a value
  const pickerCallbackRef = useRef<((id: string | null) => void) | null>(null);

  const openPicker = (fieldName: string, onApply: (id: string | null) => void, apiPath?: string) => {
    pickerCallbackRef.current = onApply;
    setPickerApiPath(apiPath);
    setPickerField(fieldName);
  };

  // Deep-loaded server data (keyed by nodeKey in the /deep response)
  const deepRef = useRef<Record<string, unknown>>({});
  // Same data as a state so accorion headers can reactively show current IDs
  const [deepData, setDeepData] = useState<Record<string, unknown>>({});

  // ── Load deep tree on open ────────────────────────────────────────────────
  useEffect(() => {
    if (!open) return;
    setForm(initial);
    setNodes({});
    deepRef.current = {};
    setDeepData({});
    setSubmitting(false);
    // Refresh dynamic extra fields from Settings whenever the dialog opens
    loadExtraFields();

    const expId = (initial as Record<string, unknown>)["experiment_id"] as string | undefined;
    if (!expId) return;

    if (projectId) {
      // Project mode: use /deep endpoint
      projectsApi.getExperimentDeep(projectId, expId).then((res) => {
        const d = res.data as Record<string, unknown>;
        deepRef.current = d;
        setDeepData(d);
      }).catch(() => {});
    } else {
      // Main DB mode: use /detail endpoint and normalise structure
      fetchExperimentDetail(expId).then((res) => {
        const det = res.data;
        const gsRaw = det.galvano_system as Record<string, unknown> | null;
        const normalized: Record<string, unknown> = {
          galvano_system: gsRaw
            ? { ...gsRaw, optics_rows: (gsRaw["optics"] ?? []) }
            : null,
          welding_condition:   det.welding_condition as Record<string, unknown> | null,
          // detail returns an array; keep all rows
          experiment_material: Array.isArray(det.experiment_material)
            ? det.experiment_material as Record<string, unknown>[]
            : (det.experiment_material ? [det.experiment_material] : []) as Record<string, unknown>[],
          shielding_condition: det.shielding_condition as Record<string, unknown> | null,
          result:              det.result as Record<string, unknown> | null,
          observation:         det.observation as Record<string, unknown> | null,
          file:                det.file as Record<string, unknown> | null,
          project:             null,
        };
        deepRef.current = normalized;
        setDeepData(normalized);
      }).catch(() => {});
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);



  // ── Expand a node ─────────────────────────────────────────────────────────
  const handleToggle = async (nodeKey: string) => {
    const cur = nodes[nodeKey];
    if (cur?.expanded) {
      setNodes((p) => ({ ...p, [nodeKey]: { ...p[nodeKey], expanded: false } }));
      return;
    }
    if (cur && !cur.loading) {
      setNodes((p) => ({ ...p, [nodeKey]: { ...p[nodeKey], expanded: true } }));
      return;
    }

    // start loading
    setNodes((p) => ({
      ...p,
      [nodeKey]: { expanded: true, loading: true, original: {}, data: {}, dirty: false },
    }));

    const def = NODE_DEFS[nodeKey];
    if (!def) return;

    // Try to get data from the /deep preload first, otherwise fetch on demand
    const deep = deepRef.current;
    let rawData: Record<string, unknown> | null = null;
    let rows: Record<string, unknown>[] | null = null;

    const deepKeyMap: Record<string, string> = {
      galvano_system: "galvano_system",
      ftheta: "galvano_system",        // nested under galvano_system.ftheta
      optics_group: "galvano_system",  // galvano_system.optics_rows
      laser_device: "galvano_system",  // nested
      laser_beams: "galvano_system",
      doe: "galvano_system",
      welding_condition: "welding_condition",
      trajectory_set: "welding_condition",
      main_trajectory: "welding_condition",
      line_parameter: "welding_condition",
      sub_trajectory: "welding_condition",
      wobbling_parameter: "welding_condition",
      experiment_material: "experiment_material",
      material_state: "experiment_material",
      material: "experiment_material",
      shielding_condition: "shielding_condition",
      result: "result",
      observation: "observation",
      file: "file",
      project: "project",
    };

    const extractFromDeep = (key: string): Record<string, unknown> | null => {
      const gs = deep["galvano_system"] as Record<string, unknown> | null;
      const wc = deep["welding_condition"] as Record<string, unknown> | null;
      const em = deep["experiment_material"] as Record<string, unknown> | null;
      switch (key) {
        case "galvano_system": return gs ?? null;
        case "ftheta": return (gs?.ftheta as Record<string, unknown>) ?? null;
        case "welding_condition": return wc ?? null;
        case "trajectory_set": return (wc?.trajectory_set as Record<string, unknown>) ?? null;
        case "main_trajectory": return ((wc?.trajectory_set as Record<string, unknown>)?.main_trajectory as Record<string, unknown>) ?? null;
        case "line_parameter": return (((wc?.trajectory_set as Record<string, unknown>)?.main_trajectory as Record<string, unknown>)?.line_parameter as Record<string, unknown>) ?? null;
        case "sub_trajectory": return ((wc?.trajectory_set as Record<string, unknown>)?.sub_trajectory as Record<string, unknown>) ?? null;
        case "wobbling_parameter": return (((wc?.trajectory_set as Record<string, unknown>)?.sub_trajectory as Record<string, unknown>)?.wobbling_parameter as Record<string, unknown>) ?? null;
        case "experiment_material": return null; // array — handled separately
        case "material_state": return ((Array.isArray(em) ? (em as Record<string, unknown>[])[0] : em as Record<string, unknown> | null)?.material_state as Record<string, unknown>) ?? null;
        case "material": return (((Array.isArray(em) ? (em as Record<string, unknown>[])[0] : em as Record<string, unknown> | null)?.material_state as Record<string, unknown>)?.material as Record<string, unknown>) ?? null;
        case "shielding_condition": return deep["shielding_condition"] as Record<string, unknown> ?? null;
        case "result": return deep["result"] as Record<string, unknown> ?? null;
        case "observation": return deep["observation"] as Record<string, unknown> ?? null;
        case "file": return deep["file"] as Record<string, unknown> ?? null;
        case "project": return deep["project"] as Record<string, unknown> ?? null;
        case "optics_group": {
          const arr = (gs?.optics_rows as Record<string, unknown>[]) ?? [];
          return arr.length > 0 ? arr[0] : null;  // representative
        }
        case "laser_device": {
          const opticsRows = (gs?.optics_rows as Record<string, unknown>[]) ?? [];
          for (const o of opticsRows) {
            if (o.laser_device) return o.laser_device as Record<string, unknown>;
          }
          return null;
        }
        case "laser_beams": return null; // handled as array
        case "doe": {
          const opticsRows2 = (gs?.optics_rows as Record<string, unknown>[]) ?? [];
          for (const o of opticsRows2) {
            if (o.doe) return o.doe as Record<string, unknown>;
          }
          return null;
        }
        default: return null;
      }
    };

    // Array nodes
    if (nodeKey === "experiment_material") {
      const emArr = deep["experiment_material"];
      rows = Array.isArray(emArr) ? (emArr as Record<string, unknown>[]) : [];
    } else if (nodeKey === "optics_group") {
      const gs = deep["galvano_system"] as Record<string, unknown> | null;
      rows = (gs?.optics_rows as Record<string, unknown>[]) ?? [];
    } else if (nodeKey === "laser_beams") {
      const gs = deep["galvano_system"] as Record<string, unknown> | null;
      const opticsRows = (gs?.optics_rows as Record<string, unknown>[]) ?? [];
      // Get first laser_device's laser_beams
      for (const o of opticsRows) {
        const ld = o.laser_device as Record<string, unknown> | null;
        if (ld?.laser_beams) {
          rows = ld.laser_beams as Record<string, unknown>[];
          break;
        }
      }
      rows = rows ?? [];
    }

    if (rows !== null) {
      // Strip PKs from rows
      const makeEditable = (r: Record<string, unknown>) => {
        const copy = { ...r };
        delete copy[def.pkField];
        return copy;
      };
      setNodes((p) => ({
        ...p,
        [nodeKey]: {
          expanded: true, loading: false,
          original: {}, data: {}, dirty: false,
          rows: rows!.map((r) => ({ original: r, data: makeEditable(r), dirty: false })),
        },
      }));
      return;
    }

    rawData = extractFromDeep(nodeKey);
    if (!rawData) {
      // Fallback: try fetch from main DB using current FK value
      const fkBranchMap: Record<string, keyof ProjectExperiment> = {
        galvano_system: "galvano_system_id",
        welding_condition: "welding_condition_id",
        experiment_material: "experiment_material_id",
        shielding_condition: "shielding_condition_id",
        result: "result_id",
        observation: "observation_id",
        file: "file_id",
        project: "project_id",
      };
      const masterPathMap: Record<string, string> = {
        galvano_system: "galvano-systems",
        ftheta: "ftheta",
        welding_condition: "welding-conditions",
        trajectory_set: "trajectory-sets",
        main_trajectory: "main-trajectories",
        line_parameter: "line-parameters",
        sub_trajectory: "sub-trajectories",
        wobbling_parameter: "wobbling-parameters",
        experiment_material: "experiment-materials",
        material_state: "material-states",
        material: "materials",
        shielding_condition: "shielding-conditions",
        result: "results",
        observation: "observations",
        file: "files",
        laser_device: "laser-devices",
        doe: "doe",
      };
      const path = masterPathMap[nodeKey];
      const fkKey = fkBranchMap[nodeKey];
      const idVal = fkKey ? (form[fkKey] as string | null) : null;
      if (path && idVal) {
        try {
          const res = await api.get(`/api/masters/${path}/${idVal}`);
          rawData = res.data as Record<string, unknown>;
        } catch { /* keep empty */ }
      }
    }

    const clean = { ...(rawData ?? {}) };
    delete clean[def.pkField];

    setNodes((p) => ({
      ...p,
      [nodeKey]: { expanded: true, loading: false, original: rawData ?? {}, data: clean, dirty: false },
    }));
  };

  // ── Field change ──────────────────────────────────────────────────────────
  const handleChange = (nodeKey: string, fieldKey: string, value: unknown) => {
    setNodes((p) => ({
      ...p,
      [nodeKey]: { ...p[nodeKey], data: { ...p[nodeKey].data, [fieldKey]: value }, dirty: true },
    }));
  };

  const handleArrayChange = (nodeKey: string, rowIdx: number, fieldKey: string, value: unknown) => {
    setNodes((p) => {
      const rows = [...(p[nodeKey].rows ?? [])];
      rows[rowIdx] = { ...rows[rowIdx], data: { ...rows[rowIdx].data, [fieldKey]: value }, dirty: true };
      return { ...p, [nodeKey]: { ...p[nodeKey], rows, dirty: rows.some((r) => r.dirty) } };
    });
  };

  const createEmptyRowData = (nodeKey: string): Record<string, unknown> => {
    const def = NODE_DEFS[nodeKey];
    const data: Record<string, unknown> = {};
    for (const field of def?.fields ?? []) {
      if (field.type === "boolean") data[field.key] = false;
      else if (field.type === "number") data[field.key] = null;
      else data[field.key] = "";
    }
    if (nodeKey === "experiment_material") {
      data["material_state"] = {};
    }
    if (nodeKey === "optics_group") {
      data["laser_device"] = {};
      data["doe"] = {};
    }
    return data;
  };

  const addArrayRow = (nodeKey: string) => {
    setNodes((p) => {
      const current = p[nodeKey] ?? { expanded: true, loading: false, original: {}, data: {}, dirty: false, rows: [] };
      const nextRows = [...(current.rows ?? [])];
      nextRows.push({
        original: {},
        data: createEmptyRowData(nodeKey),
        dirty: true,
        nestedDirty: true,
        isNew: true,
      });
      return {
        ...p,
        [nodeKey]: {
          ...current,
          expanded: true,
          loading: false,
          rows: nextRows,
          dirty: true,
        },
      };
    });
  };

  const removeArrayRow = (nodeKey: string, rowIdx: number) => {
    setNodes((p) => {
      const rows = [...(p[nodeKey]?.rows ?? [])];
      rows.splice(rowIdx, 1);
      return {
        ...p,
        [nodeKey]: {
          ...p[nodeKey],
          rows,
          dirty: rows.some((r) => r.dirty),
        },
      };
    });
  };

  const isBlankRowData = (rowData: Record<string, unknown> | null | undefined): boolean => {
    if (!rowData) return true;
    const values = Object.values(rowData).filter((v) => v !== undefined);
    if (values.length === 0) return true;
    return values.every((v) => {
      if (v === null || v === "") return true;
      if (typeof v === "number" && Number.isNaN(v)) return true;
      if (Array.isArray(v) && v.length === 0) return true;
      if (v && typeof v === "object") {
        const nested = Object.values(v as Record<string, unknown>);
        return nested.length === 0 || nested.every((nestedValue) => nestedValue === null || nestedValue === "" || nestedValue === undefined);
      }
      return false;
    });
  };

  // Nested field change (e.g. material_state or material inside an em row)
  const handleNestedChange = (nodeKey: string, rowIdx: number, path: string[], fieldKey: string, value: unknown) => {
    setNodes((p) => {
      const rows = [...(p[nodeKey].rows ?? [])];
      const rowData = { ...rows[rowIdx].data };
      if (path.length === 1) {
        rowData[path[0]] = { ...(rowData[path[0]] as Record<string, unknown> ?? {}), [fieldKey]: value };
      } else if (path.length === 2) {
        const outer = { ...(rowData[path[0]] as Record<string, unknown> ?? {}) };
        outer[path[1]] = { ...(outer[path[1]] as Record<string, unknown> ?? {}), [fieldKey]: value };
        rowData[path[0]] = outer;
      }
      rows[rowIdx] = { ...rows[rowIdx], data: rowData, dirty: true, nestedDirty: true };
      return { ...p, [nodeKey]: { ...p[nodeKey], rows, dirty: true } };
    });
  };

  // ── Sub-node FK change: update parent's FK field and mark parent dirty ────
  // Extract a node's raw data from the deep preload cache (including PK)
  const extractFromDeepRef = (nk: string): Record<string, unknown> | null | undefined => {
    const deep = deepRef.current;
    // Normalize: /detail endpoint uses 'optics', deep endpoint uses 'optics_rows'
    const gsRaw = deep["galvano_system"] as Record<string, unknown> | null;
    const gs = gsRaw ? {
      ...gsRaw,
      optics_rows: (gsRaw["optics_rows"] ?? gsRaw["optics"]) as Record<string, unknown>[] | undefined,
    } : null;
    const wc = deep["welding_condition"] as Record<string, unknown> | null;
    const em = deep["experiment_material"] as Record<string, unknown> | null;
    const ts = (wc?.trajectory_set as Record<string, unknown>) ?? null;
    const mt = (ts?.main_trajectory as Record<string, unknown>) ?? null;
    const st = (ts?.sub_trajectory as Record<string, unknown>) ?? null;
    const opticsRows = (gs?.optics_rows as Record<string, unknown>[]) ?? [];
    switch (nk) {
      case "galvano_system":      return gsRaw;
      case "ftheta":              return (gs?.ftheta as Record<string, unknown>) ?? null;
      case "optics_group":        return opticsRows[0] ?? null;
      case "laser_device": {
        for (const o of opticsRows) { if (o.laser_device) return o.laser_device as Record<string, unknown>; }
        return null;
      }
      case "doe": {
        for (const o of opticsRows) { if (o.doe) return o.doe as Record<string, unknown>; }
        return null;
      }
      case "welding_condition":   return wc;
      case "trajectory_set":      return ts;
      case "main_trajectory":     return mt;
      case "line_parameter":      return (mt?.line_parameter as Record<string, unknown>) ?? null;
      case "sub_trajectory":      return st;
      case "wobbling_parameter":  return (st?.wobbling_parameter as Record<string, unknown>) ?? null;
      case "experiment_material": return null; // array — handled separately
      case "material_state": return ((Array.isArray(em) ? (em as Record<string, unknown>[])[0] : em)?.material_state as Record<string, unknown>) ?? null;
      case "material": return (((Array.isArray(em) ? (em as Record<string, unknown>[])[0] : em)?.material_state as Record<string, unknown>)?.material as Record<string, unknown>) ?? null;
      case "shielding_condition": return (deep["shielding_condition"] as Record<string, unknown>) ?? null;
      case "result":              return (deep["result"] as Record<string, unknown>) ?? null;
      case "observation":         return (deep["observation"] as Record<string, unknown>) ?? null;
      case "file":                return (deep["file"] as Record<string, unknown>) ?? null;
      case "project":             return (deep["project"] as Record<string, unknown>) ?? null;
      default: {
        const parentKey = SUB_NODE_PARENT[nk]?.parentKey;
        if (parentKey === "main_trajectory") return (mt?.[nk] as Record<string, unknown>) ?? null;
        if (parentKey === "sub_trajectory") return (st?.[nk] as Record<string, unknown>) ?? null;
        return undefined;
      }
    }
  };

  // Extract a node's data (minus PK) from the deep preload cache
  const getDataFromDeep = (nk: string): Record<string, unknown> => {
    const def = NODE_DEFS[nk];
    const raw = extractFromDeepRef(nk);
    if (!raw) return {};
    const clean = { ...raw };
    delete clean[def.pkField];
    return clean;
  };

  const handleSubFkChange = async (nodeKey: string, newId: string | null) => {
    const info = SUB_NODE_PARENT[nodeKey];
    if (!info) return;
    const { parentKey, fkField } = info;
    const def = NODE_DEFS[nodeKey];
    let freshData: Record<string, unknown> | null = null;
    if (newId) {
      const path = MAIN_CREATE_PATH[def.table];
      const hasDetail = ["trajectory_set", "main_trajectory", "sub_trajectory", "material_state"].includes(nodeKey);
      try {
        const res = await api.get(`/api/masters/${path}/${encodeURIComponent(newId)}${hasDetail ? "/detail" : ""}`);
        freshData = res.data as Record<string, unknown>;
      } catch {
        alert("選択したIDの詳細を取得できませんでした。選択は変更していません。");
        return;
      }
    }
    const branchPath = [nodeKey];
    let ancestor = nodeKey;
    while (SUB_NODE_PARENT[ancestor]) {
      ancestor = SUB_NODE_PARENT[ancestor].parentKey;
      branchPath.unshift(ancestor);
    }
    const replaceBranch = (tree: Record<string, unknown>, path: string[]): Record<string, unknown> => {
      const [key, ...rest] = path;
      if (rest.length === 0) return { ...tree, [key]: freshData };
      return { ...tree, [key]: replaceBranch((tree[key] as Record<string, unknown>) ?? {}, rest) };
    };
    deepRef.current = replaceBranch(deepRef.current, branchPath);
    setDeepData(deepRef.current);
    setNodes((prev) => {
      const existing = prev[parentKey];
      const parentData =
        existing?.data && Object.keys(existing.data).length > 0
          ? { ...existing.data }
          : getDataFromDeep(parentKey);
      const next = {
        ...prev,
        [parentKey]: {
          expanded: true,
          loading: false,
          original: existing?.original ?? {},
          data: { ...parentData, [fkField]: newId },
          dirty: true,
        },
      };
      for (const key of Object.keys(NODE_DEFS)) {
        if (key !== nodeKey && !isDescendant(nodeKey, key)) continue;
        const raw = key === nodeKey ? freshData : extractFromDeepRef(key);
        const data = { ...(raw ?? {}) };
        delete data[NODE_DEFS[key].pkField];
        next[key] = { expanded: true, loading: false, original: raw ?? {}, data, dirty: false };
      }
      return next;
    });
  };

  // ── Top-level FK change: reload deep data for affected branch ────────────
  // Map nodeKey → detail endpoint template (same as DETAIL_ENDPOINT in IdPickerDialog)
  const TOP_DETAIL_ENDPOINT: Record<string, string> = {
    galvano_system:      "/api/masters/galvano-systems/{id}/detail",
    welding_condition:   "/api/masters/welding-conditions/{id}/detail",
    experiment_material: "/api/masters/experiment-materials/{id}/detail",
    shielding_condition: "/api/masters/shielding-conditions/{id}",
    result:              "/api/masters/results/{id}",
    observation:         "/api/masters/observations/{id}",
    file:                "/api/masters/files/{id}",
    project:             "/api/masters/projects/{id}",
  };

  const handleTopFkChange = async (nodeKey: string, expFk: string, newId: string | null) => {
    // 1. Update the experiment FK field in form
    setForm((p) => ({ ...p, [expFk]: newId }));
    // 2. Mark expanded nodes in this branch as loading (accordion stays open)
    setNodes((prev) => {
      const next = { ...prev };
      for (const k of Object.keys(NODE_DEFS)) {
        if (k === nodeKey || isDescendant(nodeKey, k)) {
          const wasExpanded = prev[k]?.expanded ?? false;
          next[k] = { expanded: wasExpanded, loading: wasExpanded, original: {}, data: {}, dirty: false };
        }
      }
      return next;
    });

    // 3. If cleared, reset deepRef and clear loading flags
    if (!newId) {
      deepRef.current = { ...deepRef.current, [nodeKey]: null };
      setDeepData((p) => ({ ...p, [nodeKey]: null }));
      setNodes((prev) => {
        const next = { ...prev };
        for (const k of Object.keys(NODE_DEFS)) {
          if ((k === nodeKey || isDescendant(nodeKey, k)) && next[k]?.loading) {
            next[k] = { ...next[k], loading: false };
          }
        }
        return next;
      });
      return;
    }

    // 4. Fetch fresh detail
    const tpl = TOP_DETAIL_ENDPOINT[nodeKey];
    if (!tpl) return;
    try {
      const res = await api.get(tpl.replace("{id}", newId));
      let freshData = res.data as Record<string, unknown> | Record<string, unknown>[];
      // Normalize galvano_system: /detail uses 'optics', deep endpoint uses 'optics_rows'
      if (nodeKey === "galvano_system" && !Array.isArray(freshData) && freshData["optics"] !== undefined) {
        freshData = { ...freshData, optics_rows: freshData["optics"] };
      }
      deepRef.current = { ...deepRef.current, [nodeKey]: freshData };
      setDeepData((p) => ({ ...p, [nodeKey]: freshData }));

      // 5. Populate all nodes in this branch (expanded and non-expanded)
      //    so that opening a child accordion after an ID swap shows fresh data
      setNodes((prev) => {
        const next = { ...prev };

        // Helper to build rows for array nodes from freshData
        const getArrayRows = (k: string): Record<string, unknown>[] => {
          if (k === "experiment_material") {
            return Array.isArray(freshData) ? freshData : [];
          }
          if (Array.isArray(freshData)) return [];
          if (k === "optics_group") {
            const arr = (freshData["optics_rows"] ?? freshData["optics"]) as Record<string, unknown>[] | undefined;
            return arr ?? [];
          }
          if (k === "laser_beams") {
            const opticsArr = (freshData["optics_rows"] ?? freshData["optics"]) as Record<string, unknown>[] | undefined;
            for (const o of (opticsArr ?? [])) {
              const ld = o["laser_device"] as Record<string, unknown> | null;
              if (ld?.laser_beams) return ld.laser_beams as Record<string, unknown>[];
            }
          }
          return [];
        };

        for (const k of Object.keys(NODE_DEFS)) {
          if (!(k === nodeKey || isDescendant(nodeKey, k))) continue;
          const node = next[k] ?? { expanded: false, loading: false, original: {}, data: {}, dirty: false };
          const def = NODE_DEFS[k];
          if (def.isArray) {
            const rows = getArrayRows(k);
            const makeEditable = (r: Record<string, unknown>) => { const c = { ...r }; delete c[def.pkField]; return c; };
            next[k] = {
              ...node, expanded: true, loading: false,
              rows: rows.map((r) => ({ original: r, data: makeEditable(r), dirty: false })),
            };
            continue;
          }
          const raw = extractFromDeepRef(k);
          if (raw !== undefined) {
            const clean = { ...(raw ?? {}) };
            if (def.pkField) delete clean[def.pkField];
            next[k] = { ...node, expanded: true, loading: false, original: raw ?? {}, data: clean };
          } else {
            next[k] = { ...node, loading: false };
          }
        }
        return next;
      });
    } catch {
      setNodes((prev) => {
        const next = { ...prev };
        for (const k of Object.keys(NODE_DEFS)) {
          if ((k === nodeKey || isDescendant(nodeKey, k)) && next[k]?.loading) {
            next[k] = { ...next[k], loading: false };
          }
        }
        return next;
      });
    }
  };

  // Returns true if `childKey` is a descendant of `parentKey` in the node tree
  function isDescendant(parentKey: string, childKey: string): boolean {
    const visited = new Set<string>();
    let current = childKey;
    while (!visited.has(current)) {
      visited.add(current);
      const parent = SUB_NODE_PARENT[current]?.parentKey
        ?? Object.values(NODE_DEFS).find(def => def.children?.includes(current))?.key;
      if (!parent) return false;
      if (parent === parentKey) return true;
      current = parent;
    }
    return false;
  }

  // ── Save: bottom-up commit ────────────────────────────────────────────────
  const handleSave = async () => {
    setSubmitting(true);
    try {
      const expPayload: Record<string, unknown> = { ...form };
      const deep = deepRef.current;

      const createRecord = async (table: string, data: Record<string, unknown>) => {
        if (projectId) {
          const res = await api.post(`/api/projects/${projectId}/records/${table}`, data);
          return res.data as Record<string, unknown>;
        }
        const path = MAIN_CREATE_PATH[table];
        if (!path) throw new Error(`No API path for table: ${table}`);
        const res = await api.post(`/api/masters/${path}`, data);
        return res.data as Record<string, unknown>;
      };

      // Returns data for a node: expanded state if available, otherwise deepRef cache.
      // The PKs are stripped so the backend assigns a fresh UUID.
      const getNodeData = (nodeKey: string): Record<string, unknown> => {
        const def = NODE_DEFS[nodeKey];
        const n = nodes[nodeKey];
        if (n) return { ...n.data };

        const gs = deep["galvano_system"] as Record<string, unknown> | null;
        const wc = deep["welding_condition"] as Record<string, unknown> | null;
        const em = deep["experiment_material"] as Record<string, unknown> | null;
        const ts = (wc?.trajectory_set as Record<string, unknown>) ?? null;
        const mt = (ts?.main_trajectory as Record<string, unknown>) ?? null;
        const st = (ts?.sub_trajectory as Record<string, unknown>) ?? null;

        let raw: Record<string, unknown> | null = null;
        switch (nodeKey) {
          case "galvano_system":       raw = gs; break;
          case "ftheta":               raw = (gs?.ftheta as Record<string, unknown>) ?? null; break;
          case "welding_condition":    raw = wc; break;
          case "trajectory_set":       raw = ts; break;
          case "main_trajectory":      raw = mt; break;
          case "line_parameter":       raw = (mt?.line_parameter as Record<string, unknown>) ?? null; break;
          case "sub_trajectory":       raw = st; break;
          case "wobbling_parameter":   raw = (st?.wobbling_parameter as Record<string, unknown>) ?? null; break;
          case "experiment_material":  raw = em; break;
          case "material_state":       raw = ((Array.isArray(em) ? (em as Record<string, unknown>[])[0] : em)?.material_state as Record<string, unknown>) ?? null; break;
          case "material":             raw = (((Array.isArray(em) ? (em as Record<string, unknown>[])[0] : em)?.material_state as Record<string, unknown>)?.material as Record<string, unknown>) ?? null; break;
          case "shielding_condition":  raw = (deep["shielding_condition"] as Record<string, unknown>) ?? null; break;
          case "result":               raw = (deep["result"] as Record<string, unknown>) ?? null; break;
          case "observation":          raw = (deep["observation"] as Record<string, unknown>) ?? null; break;
          case "file":                 raw = (deep["file"] as Record<string, unknown>) ?? null; break;
          case "project":              raw = (deep["project"] as Record<string, unknown>) ?? null; break;
        }
        if (!raw) return {};
        const copy = { ...raw };
        delete copy[def.pkField];
        return copy;
      };

      const isDirty = (...keys: string[]) => keys.some((k) => nodes[k]?.dirty === true);

      // ── galvano branch ──────────────────────────────────────────────────
      if (isDirty("galvano_system", "ftheta", "optics_group", "laser_device", "laser_beams", "doe")) {
        const gsData = getNodeData("galvano_system");

        // ftheta
        if (isDirty("ftheta")) {
          const r = await createRecord("ftheta", getNodeData("ftheta"));
          gsData["ftheta_id"] = r["ftheta_id"];
        }

        // optics rows
        if (isDirty("optics_group", "laser_device", "laser_beams", "doe")) {
          const newOpticsId = crypto.randomUUID();
          const ogNode = nodes["optics_group"];
          const sourceRows: Record<string, unknown>[] = ogNode?.rows
            ? ogNode.rows
                .map((r) => ({ ...r.data }))
                .filter((r) => !isBlankRowData(r))
            : ((deep["galvano_system"] as Record<string, unknown>)?.optics_rows as Record<string, unknown>[]) ?? [];

          for (const rowData of sourceRows.map((r) => ({ ...r, optics_id: newOpticsId }))) {
            if (isDirty("laser_device", "laser_beams")) {
              const ldData = getNodeData("laser_device");
              if (isDirty("laser_beams")) {
                const lbNode = nodes["laser_beams"];
                const newLbId = crypto.randomUUID();
                const lbRows: Record<string, unknown>[] = lbNode?.rows
                  ? lbNode.rows.map((r) => ({ ...r.data }))
                  : (((deep["galvano_system"] as Record<string, unknown>)?.optics_rows as Record<string, unknown>[])?.[0]
                      ?.laser_device as Record<string, unknown>)?.laser_beams as Record<string, unknown>[] ?? [];
                for (const lb of lbRows) {
                  await createRecord("laser_beam", { ...lb, laser_beam_id: newLbId });
                }
                ldData["laser_beam_id"] = newLbId;
              }
              const ldRes = await createRecord("laser_device", ldData);
              rowData["laser_device_id"] = ldRes["laser_device_id"];
            }
            if (isDirty("doe")) {
              const doeRes = await createRecord("doe", getNodeData("doe"));
              rowData["doe_id"] = doeRes["doe_id"];
            }
            await createRecord("optics", rowData);
          }
          gsData["optics_id"] = newOpticsId;
        }

        const gsRes = await createRecord("galvano_system", gsData);
        expPayload["galvano_system_id"] = gsRes["galvano_system_id"];
      }

      // ── welding branch ──────────────────────────────────────────────────
      const mainType = (nodes.main_trajectory?.data ?? extractFromDeepRef("main_trajectory"))?.main_trajectory_type;
      const subType = (nodes.sub_trajectory?.data ?? extractFromDeepRef("sub_trajectory"))?.sub_trajectory_type;
      const mainParameterKey = trajectoryTypeDefsRef.current.find(td => td.parent === "main" && td.type_name === mainType)?.param_table ?? "line_parameter";
      const subParameterKey = trajectoryTypeDefsRef.current.find(td => td.parent === "sub" && td.type_name === subType)?.param_table ?? "wobbling_parameter";
      if (isDirty("welding_condition", "trajectory_set", "main_trajectory", mainParameterKey, "sub_trajectory", subParameterKey)) {
        const wcData = getNodeData("welding_condition");

        if (isDirty("trajectory_set", "main_trajectory", mainParameterKey, "sub_trajectory", subParameterKey)) {
          const tsData = getNodeData("trajectory_set");

          if (isDirty("main_trajectory", mainParameterKey)) {
            const mtData = getNodeData("main_trajectory");
            if (isDirty(mainParameterKey)) {
              const r = await createRecord(mainParameterKey, getNodeData(mainParameterKey));
              mtData["main_trajectory_parameter_id"] = r["main_trajectory_type_parameter_id"];
            }
            const r = await createRecord("main_trajectory", mtData);
            tsData["main_trajectory_id"] = r["main_trajectory_id"];
          }

          if (isDirty("sub_trajectory", subParameterKey)) {
            const stData = getNodeData("sub_trajectory");
            if (isDirty(subParameterKey)) {
              const r = await createRecord(subParameterKey, getNodeData(subParameterKey));
              stData["sub_trajectory_parameter_id"] = r["sub_trajectory_type_parameter_id"];
            }
            const r = await createRecord("sub_trajectory", stData);
            tsData["sub_trajectory_id"] = r["sub_trajectory_id"];
          }

          const tsRes = await createRecord("trajectory_set", tsData);
          wcData["trajectory_set_id"] = tsRes["trajectory_set_id"];
        }

        const wcRes = await createRecord("welding_condition", wcData);
        expPayload["welding_condition_id"] = wcRes["welding_condition_id"];
      }

      // ── material branch ─────────────────────────────────────────────────
      if (isDirty("experiment_material", "material_state", "material")) {
        const newEmId = crypto.randomUUID();
        const emNode = nodes["experiment_material"];
        const emRowStates = (emNode?.rows ?? (
          (Array.isArray(deep["experiment_material"])
            ? (deep["experiment_material"] as Record<string, unknown>[])
            : deep["experiment_material"] ? [deep["experiment_material"] as Record<string, unknown>] : [])
          .map(r => ({ original: r, data: r, dirty: false, nestedDirty: false }))
        )).filter((row) => !isBlankRowData(row.data));

        for (const row of emRowStates) {
          const rowData: Record<string, unknown> = { ...row.data, experiment_material_id: newEmId };
          delete rowData["material_state"]; // nested object — not a DB column

          if (row.nestedDirty) {
            // material_state fields were explicitly edited per-row via handleNestedChange
            const msDataNested = row.data["material_state"] as Record<string, unknown> | null;
            if (msDataNested) {
              const msData = { ...msDataNested };
              delete msData["material_state_id"];
              const matDataNested = msData["material"] as Record<string, unknown> | null;
              delete msData["material"];
              if (matDataNested) {
                const matData = { ...matDataNested };
                delete matData["material_id"];
                const matRes = await createRecord("material", matData);
                msData["material_id"] = matRes["material_id"];
              }
              const msRes = await createRecord("material_state", msData);
              rowData["material_state_id"] = msRes["material_state_id"];
            }
          } else if (isDirty("material_state", "material")) {
            // Global material_state node was explicitly modified (fallback)
            const msData = getNodeData("material_state");
            if (isDirty("material")) {
              const r = await createRecord("material", getNodeData("material"));
              msData["material_id"] = r["material_id"];
            }
            const r = await createRecord("material_state", msData);
            rowData["material_state_id"] = r["material_state_id"];
          }
          // else: no material_state changes → keep existing material_state_id from rowData

          await createRecord("experiment_material", rowData);
        }
        expPayload["experiment_material_id"] = newEmId;
      }

      // ── leaf branches ───────────────────────────────────────────────────
      const leafMap: Array<[string, string, keyof ProjectExperiment]> = [
        ["shielding_condition", "shielding_condition", "shielding_condition_id"],
        ["result",              "result",              "result_id"],
        ["observation",         "observation",         "observation_id"],
        ["file",                "file",                "file_id"],
      ];
      for (const [nodeKey, table, expFk] of leafMap) {
        if (isDirty(nodeKey)) {
          const r = await createRecord(table, getNodeData(nodeKey));
          expPayload[expFk] = r[NODE_DEFS[nodeKey].pkField];
        }
      }

      if (projectId) {
        // Project mode: stamp project_id; optionally update project record
        expPayload["project_id"] = projectId;
        if (isDirty("project")) {
          const projData = getNodeData("project");
          await api.post(`/api/projects/${projectId}/records/project`, {
            project_id: projectId,
            ...projData,
          }).catch(() => {/* ignore if already exists */});
        }
        onSubmit?.(expPayload as Partial<ProjectExperiment>);
      } else {
        // Main DB mode: create/update the experiment directly
        const expId = (initial as Record<string, unknown>)["experiment_id"] as string | undefined;
        if (expId) {
          await updateExperiment(expId, expPayload as Partial<Experiment>);
        } else {
          await createExperiment(expPayload as Partial<Experiment>);
        }
        onSaved?.();
        onClose();
      }
    } finally {
      setSubmitting(false);
    }
  };

  // ── Current PK ID for a (nested) node, from deepData or node original ──────
  const getNodeCurrentId = (nodeKey: string): string | null => {
    const def = NODE_DEFS[nodeKey];
    // If already expanded, original holds the PK
    const n = nodes[nodeKey];
    if (n?.original?.[def.pkField]) return n.original[def.pkField] as string;
    // Otherwise read from deepData (reactive state)
    const gs = deepData["galvano_system"] as Record<string, unknown> | null;
    const wc = deepData["welding_condition"] as Record<string, unknown> | null;
    const em = deepData["experiment_material"];
    const emFirst = Array.isArray(em) ? (em as Record<string, unknown>[])[0] ?? null : em as Record<string, unknown> | null;
    const ts = (wc?.trajectory_set as Record<string, unknown>) ?? null;
    const mt = (ts?.main_trajectory as Record<string, unknown>) ?? null;
    const st = (ts?.sub_trajectory as Record<string, unknown>) ?? null;
    switch (nodeKey) {
      case "ftheta": return ((gs?.ftheta as Record<string, unknown>)?.[def.pkField] as string) ?? null;
      case "optics_group": return (gs?.optics_id as string) ?? null;
      case "laser_device": {
        const rows = (gs?.optics_rows as Record<string, unknown>[]) ?? [];
        for (const o of rows) { if (o.laser_device_id) return o.laser_device_id as string; }
        return null;
      }
      case "laser_beams": {
        const rows = (gs?.optics_rows as Record<string, unknown>[]) ?? [];
        for (const o of rows) {
          const ld = o.laser_device as Record<string, unknown> | null;
          if (ld?.laser_beam_id) return ld.laser_beam_id as string;
        }
        return null;
      }
      case "doe": {
        const rows = (gs?.optics_rows as Record<string, unknown>[]) ?? [];
        for (const o of rows) { if (o.doe_id) return o.doe_id as string; }
        return null;
      }
      case "trajectory_set": return (ts?.[def.pkField] as string) ?? null;
      case "main_trajectory": return (mt?.[def.pkField] as string) ?? null;
      case "line_parameter": return ((mt?.line_parameter as Record<string, unknown>)?.[def.pkField] as string) ?? null;
      case "sub_trajectory": return (st?.[def.pkField] as string) ?? null;
      case "wobbling_parameter": return ((st?.wobbling_parameter as Record<string, unknown>)?.[def.pkField] as string) ?? null;
      case "material_state": return ((emFirst?.material_state as Record<string, unknown>)?.[def.pkField] as string) ?? null;
      case "material": return (((emFirst?.material_state as Record<string, unknown>)?.material as Record<string, unknown>)?.[def.pkField] as string) ?? null;
      case "project": return (deepData["project"] as Record<string, unknown> | null)?.project_id as string ?? null;
      default: return (extractFromDeepRef(nodeKey)?.[def.pkField] as string) ?? null;
    }
  };

  // ── Resolve which parameter child to use based on trajectory type value ────
  const getEffectiveChildren = (nodeKey: string, nodeData: Record<string, unknown> | undefined): string[] | undefined => {
    const def = NODE_DEFS[nodeKey];
    if (!def?.children) return undefined;
    if (nodeKey === "main_trajectory") {
      const typeName = (nodeData?.["main_trajectory_type"] ?? "") as string;
      const td = trajectoryTypeDefsRef.current.find(d => d.parent === "main" && d.type_name === typeName);
      if (td && NODE_DEFS[td.param_table]) return [td.param_table];
      return ["line_parameter"]; // fallback
    }
    if (nodeKey === "sub_trajectory") {
      const typeName = (nodeData?.["sub_trajectory_type"] ?? "") as string;
      const td = trajectoryTypeDefsRef.current.find(d => d.parent === "sub" && d.type_name === typeName);
      if (td && NODE_DEFS[td.param_table]) return [td.param_table];
      return ["wobbling_parameter"]; // fallback
    }
    return def.children;
  };

  // ── Render one node accordion ─────────────────────────────────────────────
  const renderNode = (nodeKey: string, depth = 0) => {
    const def = NODE_DEFS[nodeKey];
    if (!def) return null;
    const node = nodes[nodeKey];
    const isExpanded = node?.expanded ?? false;
    const isDirty = node?.dirty ?? false;
    const currentId = getNodeCurrentId(nodeKey);

    return (
      <Accordion
        key={nodeKey}
        expanded={isExpanded}
        onChange={() => handleToggle(nodeKey)}
        disableGutters
        sx={{
          mb: 0.5, "&:before": { display: "none" },
          border: "1px solid", borderColor: isDirty ? "warning.main" : "divider",
          borderRadius: "4px !important",
          ml: depth * 2,
        }}
      >
        <AccordionSummary expandIcon={<ExpandMoreIcon />} sx={{ minHeight: 44 }}>
          <Box sx={{ display: "flex", alignItems: "center", gap: 1, width: "100%" }}>
            <Typography variant="body2" fontWeight={600} sx={{ minWidth: 160 }}>{def.label}</Typography>
            {currentId ? (
              <Tooltip title={currentId}>
                <Typography variant="caption" sx={{ fontFamily: "monospace", color: "text.secondary" }}>
                  {currentId.slice(0, 14)}…
                </Typography>
              </Tooltip>
            ) : (
              <Typography variant="caption" color="text.disabled">— (empty)</Typography>
            )}
            {isDirty && (
              <Chip label="modified → new record" size="small" color="warning"
                variant="outlined" icon={<FiberNewIcon />} sx={{ ml: "auto", mr: 2 }} />
            )}
          </Box>
        </AccordionSummary>

        <AccordionDetails sx={{ pt: 1.5, pb: 2 }}>
          {node?.loading ? (
            <Box sx={{ display: "flex", justifyContent: "center", py: 2 }}>
              <CircularProgress size={22} />
            </Box>
          ) : def.isArray ? (
            // Array node
            <>
              <Box sx={{ display: "flex", justifyContent: "flex-end", mb: 1.5 }}>
                <Button size="small" variant="outlined" onClick={() => addArrayRow(nodeKey)}>
                  Add row
                </Button>
              </Box>
              {(node?.rows ?? []).length === 0 ? (
                <Typography variant="caption" color="text.secondary">No rows yet.</Typography>
              ) : (
                (node?.rows ?? []).map((row, idx) => (
                  <Box key={idx} sx={{ mb: 1.5, p: 1.5, border: "1px dashed", borderColor: "divider", borderRadius: 1 }}>
                    <Box sx={{ display: "flex", alignItems: "center", justifyContent: "space-between", mb: 1 }}>
                      <Typography variant="caption" color="text.secondary">
                        Row {idx + 1} {row.dirty ? " — modified" : ""}
                      </Typography>
                      <Button
                        size="small"
                        color="error"
                        variant="outlined"
                        startIcon={<DeleteOutlineRoundedIcon fontSize="small" />}
                        onClick={() => removeArrayRow(nodeKey, idx)}
                      >
                        Delete
                      </Button>
                    </Box>
                    <FieldGrid
                      fields={getNodeFields(nodeKey)}
                      data={row.data}
                      onChange={(k, v) => handleArrayChange(nodeKey, idx, k, v)}
                    />
                    {/* Child nodes for each array row: only shown for optics_group */}
                    {nodeKey === "optics_group" && idx === 0 && def.children?.map((ck) =>
                      renderNode(ck, 0)
                    )}
                  </Box>
                ))
              )}
            </>
          ) : (
            <>
              {/* Sub-node ID change (for non-top-level nodes that have a parent FK) */}
              {SUB_NODE_PARENT[nodeKey] && (
                <Box sx={{ display: "flex", alignItems: "center", gap: 1, mb: 1.5 }}>
                  <Typography variant="caption" color="text.secondary" sx={{ minWidth: 80 }}>
                    Change ID:
                  </Typography>
                  <Typography variant="caption" sx={{ fontFamily: "monospace", flex: 1, color: currentId ? "text.primary" : "text.disabled" }}>
                    {currentId ?? "— (not set)"}
                  </Typography>
                  <Button
                    size="small"
                    variant="outlined"
                    startIcon={<EditIcon fontSize="small" />}
                    onClick={() => openPicker(
                      def.pkField,
                      (v) => { void handleSubFkChange(nodeKey, v); },
                      MAIN_CREATE_PATH[def.table]?.startsWith("dyn-params/")
                        ? `/api/masters/${MAIN_CREATE_PATH[def.table]}` : undefined,
                    )}
                    sx={{ flexShrink: 0 }}
                  >
                    Select ID
                  </Button>
                </Box>
              )}
              <FieldGrid
                fields={getNodeFields(nodeKey)}
                data={node?.data ?? {}}
                onChange={(k, v) => handleChange(nodeKey, k, v)}
              />
              {/* Children */}
              {getEffectiveChildren(nodeKey, node?.data) && isExpanded && (
                <Box sx={{ mt: 1.5 }}>
                  {(getEffectiveChildren(nodeKey, node?.data) ?? [])
                    .filter((ck) => nodeKey !== "optics_group") // optics_group children rendered per-row
                    .map((ck) => renderNode(ck, 1))}
                </Box>
              )}
            </>
          )}
        </AccordionDetails>
      </Accordion>
    );
  };

  const isBusy = saving || submitting;

  return (
    <Dialog open={open} onClose={onClose} fullWidth maxWidth="md" scroll="paper">
      <DialogTitle>{title}</DialogTitle>
      <DialogContent dividers>
        {/* Top-level remarks */}
        <TextField
          fullWidth size="small" label="remarks" multiline rows={2}
          value={form.remarks ?? ""}
          onChange={(e) => setForm((p) => ({ ...p, remarks: e.target.value || null }))}
          sx={{ mb: 2 }}
        />

        {/* Top-level FK branches */}
        {TOP_BRANCHES.filter(({ nodeKey }) => projectId || nodeKey !== "project").map(({ nodeKey, expFk }) => {
          const fkVal = form[expFk] as string | null;
          const node = nodes[nodeKey];
          const isExpanded = node?.expanded ?? false;
          const isDirty = node?.dirty ?? false;
          const def = NODE_DEFS[nodeKey];

          return (
            <Accordion
              key={nodeKey}
              expanded={isExpanded}
              onChange={() => handleToggle(nodeKey)}
              disableGutters
              sx={{
                mb: 1, "&:before": { display: "none" },
                border: "2px solid",
                borderColor: isDirty ? "warning.main" : "divider",
                borderRadius: "4px !important",
              }}
            >
              <AccordionSummary expandIcon={<ExpandMoreIcon />} sx={{ minHeight: 52 }}>
                <Box sx={{ display: "flex", alignItems: "center", gap: 1.5, width: "100%" }}>
                  <Typography variant="subtitle2" fontWeight={700} sx={{ minWidth: 190 }}>
                    {def.label}
                  </Typography>
                  {fkVal ? (
                    <Tooltip title={fkVal}>
                      <Typography variant="caption" sx={{ fontFamily: "monospace", color: "text.secondary" }}>
                        {fkVal.slice(0, 14)}…
                      </Typography>
                    </Tooltip>
                  ) : (
                    <Typography variant="caption" color="text.disabled">— (empty)</Typography>
                  )}
                  {isDirty && (
                    <Chip label="modified → new record" size="small" color="warning"
                      variant="outlined" icon={<FiberNewIcon />} sx={{ ml: "auto", mr: 2 }} />
                  )}
                </Box>
              </AccordionSummary>

              <AccordionDetails sx={{ pt: 1.5, pb: 2 }}>
                {node?.loading ? (
                  <Box sx={{ display: "flex", justifyContent: "center", py: 2 }}>
                    <CircularProgress size={24} />
                  </Box>
                ) : (
                  <>
                    {/* ── Change ID ── */}
                    <Box sx={{ display: "flex", alignItems: "center", gap: 1, mb: 1.5 }}>
                      <Typography variant="caption" color="text.secondary" sx={{ minWidth: 80 }}>
                        Change ID:
                      </Typography>
                      <Typography variant="caption" sx={{ fontFamily: "monospace", flex: 1, color: fkVal ? "text.primary" : "text.disabled" }}>
                        {fkVal ?? "— (not set)"}
                      </Typography>
                      <Button
                        size="small"
                        variant="outlined"
                        startIcon={<EditIcon fontSize="small" />}
                        onClick={() => openPicker(expFk as string, (v) => handleTopFkChange(nodeKey, expFk as string, v))}
                        sx={{ flexShrink: 0 }}
                      >
                        Select ID
                      </Button>
                    </Box>
                    <Divider sx={{ mb: 1.5 }}>
                      <Typography variant="caption" color="text.secondary">or edit fields (new record created on save)</Typography>
                    </Divider>
                    {def.isArray ? (
                      // Array node (experiment_material)
                      <>
                        <Box sx={{ display: "flex", justifyContent: "flex-end", mb: 1.5 }}>
                          <Button size="small" variant="outlined" onClick={() => addArrayRow(nodeKey)}>
                            Add row
                          </Button>
                        </Box>
                        {(node?.rows ?? []).length === 0 ? (
                          <Typography variant="caption" color="text.secondary">No rows.</Typography>
                        ) : (
                          (node?.rows ?? []).map((row, idx) => {
                            const msData = row.data["material_state"] as Record<string, unknown> | null;
                            const matData = msData ? (msData["material"] as Record<string, unknown> | null) : null;
                            return (
                              <Box key={idx} sx={{ mb: 1.5, p: 1.5, border: "1px dashed", borderColor: "divider", borderRadius: 1 }}>
                                <Box sx={{ display: "flex", alignItems: "center", justifyContent: "space-between", mb: 1 }}>
                                  <Typography variant="caption" color="text.secondary">
                                    Row {idx + 1}{row.dirty ? " — modified" : ""}
                                  </Typography>
                                  <Button
                                    size="small"
                                    color="error"
                                    variant="outlined"
                                    startIcon={<DeleteOutlineRoundedIcon fontSize="small" />}
                                    onClick={() => removeArrayRow(nodeKey, idx)}
                                  >
                                    Delete
                                  </Button>
                                </Box>
                                <FieldGrid
                                  fields={getNodeFields(nodeKey).filter(f => f.key !== "material_state_id")}
                                  data={row.data}
                                  onChange={(k, v) => handleArrayChange(nodeKey, idx, k, v)}
                                />
                                {msData && (
                                  <Box sx={{ mt: 1, ml: 1, pl: 1.5, borderLeft: "2px solid", borderColor: "divider" }}>
                                    <Typography variant="caption" color="text.secondary" fontWeight={600} sx={{ display: "block", mb: 0.5 }}>Material State</Typography>
                                    <FieldGrid
                                      fields={getNodeFields("material_state")}
                                      data={msData}
                                      onChange={(k, v) => handleNestedChange("experiment_material", idx, ["material_state"], k, v)}
                                    />
                                    {matData && (
                                      <Box sx={{ mt: 1, ml: 1, pl: 1.5, borderLeft: "2px solid", borderColor: "divider" }}>
                                        <Typography variant="caption" color="text.secondary" fontWeight={600} sx={{ display: "block", mb: 0.5 }}>Material</Typography>
                                        <FieldGrid
                                          fields={getNodeFields("material")}
                                          data={matData}
                                          onChange={(k, v) => handleNestedChange("experiment_material", idx, ["material_state", "material"], k, v)}
                                        />
                                      </Box>
                                    )}
                                  </Box>
                                )}
                              </Box>
                            );
                          })
                        )}
                      </>
                    ) : (
                      <>
                        <FieldGrid
                          fields={getNodeFields(nodeKey)}
                          data={node?.data ?? {}}
                          onChange={(k, v) => handleChange(nodeKey, k, v)}
                        />
                        {/* Nested children */}
                        {getEffectiveChildren(nodeKey, node?.data) && isExpanded && (
                          <Box sx={{ mt: 1.5 }}>
                            {(getEffectiveChildren(nodeKey, node?.data) ?? [])
                              .filter((ck) => !NODE_DEFS[nodeKey]?.isArray)
                              .map((ck) => renderNode(ck, 0))}
                          </Box>
                        )}
                      </>
                    )}
                  </>
                )}
              </AccordionDetails>
            </Accordion>
          );
        })}
      </DialogContent>

      <DialogActions>
        <Button onClick={onClose} disabled={isBusy}>Cancel</Button>
        <Button variant="contained" onClick={handleSave} disabled={isBusy}>
          {isBusy ? <CircularProgress size={18} /> : "Save"}
        </Button>
      </DialogActions>

      {/* ── ID picker (shared across all nodes) ── */}
      {pickerField && (
        <IdPickerDialog
          open={!!pickerField}
          fieldName={pickerField}
          apiPath={pickerApiPath}
          currentValue={null}
          onClose={() => setPickerField(null)}
          onApply={(id) => {
            if (pickerCallbackRef.current) pickerCallbackRef.current(id);
            setPickerField(null);
          }}
        />
      )}
    </Dialog>
  );
}
