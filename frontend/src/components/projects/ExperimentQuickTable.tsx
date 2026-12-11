/**
 * ExperimentQuickTable
 *
 * Compact, directly-editable alternative to the full Experiment List table.
 * Columns follow the project's Report Settings "実験表" (experiment table) field
 * selection. Row click still opens the existing right-side detail panel; a
 * double-click on an editable cell switches it into an inline text field.
 *
 * Editing a cell never mutates the shared sub-record in place (other
 * experiments may point at the same id): the backend either auto-creates a
 * new record, or — if an existing record already matches the edited values
 * exactly — asks whether to create a new one anyway or reuse the match.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import {
  Autocomplete, Box, Button, CircularProgress, Dialog, DialogActions, DialogContent, DialogTitle,
  IconButton, MenuItem, Paper, Select, Table, TableBody, TableCell, TableContainer, TableHead, TableRow,
  TextField, Tooltip, Typography,
} from "@mui/material";
import ContentCopyIcon from "@mui/icons-material/ContentCopy";
import EditIcon from "@mui/icons-material/Edit";
import DeleteIcon from "@mui/icons-material/Delete";
import { projectsApi } from "../../api/projects";
import type { ProjectExperiment, QuickEditResponse } from "../../api/projects";
import { listDataFiles } from "../../api/experiments";

// Fields storing a path into the data/ directory — edited via a searchable file picker
// (backed by GET /api/io/data-files) in addition to free text, so both the existing OCT
// auto-write flow and manual selection/typing keep working.
const PATH_FIELD_NAMES = new Set(["trajectory_csv_path", "oct_surface_csv_path", "oct_depth_csv_path", "oct_result_csv_path"]);

// Sections whose own (non-nested) fields map 1:1 onto a table hanging directly off Experiment.
const EDITABLE_SECTION_NODE_KEYS: Record<string, string> = {
  "Welding Condition": "welding_condition",
  "Shielding Condition": "shielding_condition",
  "Result": "result",
  "Observation": "observation",
};

// Trajectory section fields are prefixed with their sub-table's display name (e.g. "Line Parameter / length_mm");
// editing cascades new records up through TrajectorySet to a new WeldingCondition (see backend _edit_trajectory_chain).
const TRAJECTORY_PREFIX_NODE_KEYS: Record<string, string> = {
  "Trajectory Set": "trajectory_set",
  "Main Trajectory": "main_trajectory",
  "Line Parameter": "line_parameter",
  "Sub Trajectory": "sub_trajectory",
  "Wobbling": "wobbling_parameter",
};

// Experiment Material fields are prefixed "Role[<role>] / ..."; the sub-path after the role identifies
// which table in the ExperimentMaterial[role] → MaterialState → Material chain is being edited.
const MATERIAL_SUB_NODE_KEYS: Record<string, string> = {
  "Material State": "material_state",
  "Material": "material",
};

interface ColumnDef {
  key: string;
  section: string;
  field: string;
  /** Field name as sent to the backend (strips the Trajectory/Experiment Material prefix from `field`). */
  apiField: string;
  nodeKey: string | null;
  editable: boolean;
  isBoolean: boolean;
  /** Set for Experiment Material columns — which role's row to edit. */
  materialRole: string | null;
}

interface EditingCell {
  expId: string;
  col: ColumnDef;
}

interface ConfirmState {
  expId: string;
  col: ColumnDef;
  value: string;
  matches: { id: string; data: Record<string, unknown> }[];
}

interface RangeSelection {
  colKey: string;
  expIds: Set<string>;
  anchorIdx: number;
}

interface BulkConfirmState {
  col: ColumnDef;
  value: string;
  /** Rows whose dry-run found an identical existing record (not yet applied). */
  pending: { expId: string; matchId: string }[];
}

interface Props {
  projectId: string;
  experiments: ProjectExperiment[];
  selectedExpId: string | null;
  onRowClick: (exp: ProjectExperiment) => void;
  onCopy: (exp: ProjectExperiment) => void;
  onEdit: (exp: ProjectExperiment) => void;
  onDelete: (expId: string) => void;
  /** Called after any edit actually applies, so the parent can refresh its own (FK-bearing) experiment list. */
  onDataChanged: () => void;
}

export default function ExperimentQuickTable({ projectId, experiments, selectedExpId, onRowClick, onCopy, onEdit, onDelete, onDataChanged }: Props) {
  const [columns, setColumns] = useState<ColumnDef[]>([]);
  const [rows, setRows] = useState<Record<string, Record<string, unknown>>>({});
  const [loading, setLoading] = useState(true);
  const [editing, setEditing] = useState<EditingCell | null>(null);
  const [draftValue, setDraftValue] = useState("");
  const [saving, setSaving] = useState(false);
  const [confirmState, setConfirmState] = useState<ConfirmState | null>(null);
  const [rangeSel, setRangeSel] = useState<RangeSelection | null>(null);
  const [bulkValue, setBulkValue] = useState("");
  const [bulkConfirm, setBulkConfirm] = useState<BulkConfirmState | null>(null);
  const [dataFilePaths, setDataFilePaths] = useState<string[]>([]);
  const draggingRef = useRef(false);
  const dragAnchorRef = useRef<{ colKey: string; idx: number } | null>(null);

  useEffect(() => {
    const stopDrag = () => { draggingRef.current = false; };
    window.addEventListener("mouseup", stopDrag);
    return () => window.removeEventListener("mouseup", stopDrag);
  }, []);

  useEffect(() => {
    listDataFiles().then(res => setDataFilePaths(res.data.map(f => `data/${f.path}`))).catch(() => {});
  }, []);

  const fieldKey = (section: string, field: string) => `${section} / ${field}`;
  const experimentDefaultSections = useMemo(
    () => new Set(["Welding Condition", "Trajectory", "Shielding Condition", "Experiment Material", "Result", "Observation"]),
    [],
  );

  const loadRows = async () => {
    const res = await projectsApi.getReportTableRows(projectId);
    const map: Record<string, Record<string, unknown>> = {};
    for (const r of res.data) map[r.experiment_id] = r.values;
    setRows(map);
  };

  useEffect(() => {
    let cancelled = false;
    Promise.all([
      projectsApi.getReportTableColumns(projectId),
      projectsApi.getReportConfig(projectId),
      projectsApi.getReportTableRows(projectId),
      projectsApi.getQuickEditFieldTypes(),
    ]).then(([fieldsRes, configRes, rowsRes, fieldTypesRes]) => {
      if (cancelled) return;
      const allNormalizedKeys = fieldsRes.data.flatMap(({ section, fields }) => fields.map(f => fieldKey(section, f.normalized)));
      const defaultExperiment = fieldsRes.data
        .filter(({ section }) => experimentDefaultSections.has(section))
        .flatMap(({ section, fields }) => fields.map(f => fieldKey(section, f.normalized)));
      const selected = new Set((configRes.data.experiment_fields ?? defaultExperiment).filter(key => allNormalizedKeys.includes(key)));
      const fieldTypes = fieldTypesRes.data;
      const cols: ColumnDef[] = [];
      for (const { section, fields } of fieldsRes.data) {
        for (const { key: field, normalized } of fields) {
          if (!selected.has(fieldKey(section, normalized))) continue;
          const key = fieldKey(section, field);
          let nodeKey: string | null = null;
          let apiField = field;
          let materialRole: string | null = null;
          if (section === "Trajectory") {
            const sepIdx = field.indexOf(" / ");
            const prefix = sepIdx === -1 ? field : field.slice(0, sepIdx);
            const suffix = sepIdx === -1 ? field : field.slice(sepIdx + 3);
            if (!suffix.includes("/") && TRAJECTORY_PREFIX_NODE_KEYS[prefix]) {
              nodeKey = TRAJECTORY_PREFIX_NODE_KEYS[prefix];
              apiField = suffix;
            }
          } else if (section === "Experiment Material") {
            const roleMatch = /^Role\[(.+?)\]$/.exec(field.split(" / ")[0] ?? "");
            if (roleMatch) {
              const rest = field.slice(field.indexOf(" / ") + 3);
              const sepIdx = rest.indexOf(" / ");
              if (sepIdx === -1) {
                nodeKey = "experiment_material";
                apiField = rest;
                materialRole = roleMatch[1];
              } else {
                const subPrefix = rest.slice(0, sepIdx);
                const subSuffix = rest.slice(sepIdx + 3);
                if (!subSuffix.includes("/") && MATERIAL_SUB_NODE_KEYS[subPrefix]) {
                  nodeKey = MATERIAL_SUB_NODE_KEYS[subPrefix];
                  apiField = subSuffix;
                  materialRole = roleMatch[1];
                }
              }
            }
          } else if (!field.includes("/")) {
            nodeKey = EDITABLE_SECTION_NODE_KEYS[section] ?? null;
          }
          const editable = nodeKey != null;
          const isBoolean = editable && fieldTypes[nodeKey!]?.[apiField] === "bool";
          cols.push({ key, section, field, apiField, nodeKey, editable, isBoolean, materialRole });
        }
      }
      setColumns(cols);
      const map: Record<string, Record<string, unknown>> = {};
      for (const r of rowsRes.data) map[r.experiment_id] = r.values;
      setRows(map);
    }).finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [projectId, experimentDefaultSections]);

  const startEdit = (expId: string, col: ColumnDef) => {
    if (!col.editable) return;
    setRangeSel(null);
    const current = rows[expId]?.[col.key];
    setDraftValue(current != null ? String(current) : "");
    setEditing({ expId, col });
  };

  const applyResult = async (res: QuickEditResponse, expId: string, col: ColumnDef, value: string) => {
    if (res.status === "needs_confirmation") {
      setConfirmState({ expId, col, value, matches: res.matches });
      return;
    }
    await loadRows();
    onDataChanged();
  };

  const commitEdit = async (overrideValue?: string) => {
    if (!editing) return;
    const { expId, col } = editing;
    const value = overrideValue ?? draftValue;
    setEditing(null);
    if (!col.nodeKey) return;
    setSaving(true);
    try {
      const res = await projectsApi.quickEditField(projectId, expId, {
        node_key: col.nodeKey, field: col.apiField, value, material_role: col.materialRole ?? undefined,
      });
      await applyResult(res.data, expId, col, value);
    } finally {
      setSaving(false);
    }
  };

  const resolveConfirm = async (resolution: "new" | "merge", targetId?: string) => {
    if (!confirmState) return;
    const { expId, col, value } = confirmState;
    if (!col.nodeKey) return;
    setConfirmState(null);
    setSaving(true);
    try {
      const res = await projectsApi.quickEditField(projectId, expId, {
        node_key: col.nodeKey, field: col.apiField, value, resolution, target_id: targetId,
        material_role: col.materialRole ?? undefined,
      });
      await applyResult(res.data, expId, col, value);
    } finally {
      setSaving(false);
    }
  };

  const startRangeDrag = (col: ColumnDef, expId: string, idx: number) => {
    draggingRef.current = true;
    dragAnchorRef.current = { colKey: col.key, idx };
    setRangeSel({ colKey: col.key, anchorIdx: idx, expIds: new Set([expId]) });
  };

  const extendRangeDrag = (col: ColumnDef, idx: number) => {
    const anchor = dragAnchorRef.current;
    if (!draggingRef.current || !anchor || anchor.colKey !== col.key) return;
    const lo = Math.min(anchor.idx, idx);
    const hi = Math.max(anchor.idx, idx);
    setRangeSel({ colKey: col.key, anchorIdx: anchor.idx, expIds: new Set(experiments.slice(lo, hi + 1).map(e => e.experiment_id)) });
  };

  // Bulk-apply a value to every experiment in the current range selection. Dry-runs each row first;
  // rows with no existing duplicate are applied immediately. If ANY rows DO match an existing record,
  // a single aggregate dialog asks once whether to create new records for all of them or merge all of
  // them with their existing match — never one confirmation per row.
  const applyBulkValue = async (value: string) => {
    if (!rangeSel) return;
    const col = columns.find(c => c.key === rangeSel.colKey);
    if (!col?.nodeKey) return;
    setSaving(true);
    try {
      const pending: { expId: string; matchId: string }[] = [];
      for (const expId of rangeSel.expIds) {
        const res = await projectsApi.quickEditField(projectId, expId, {
          node_key: col.nodeKey, field: col.apiField, value, material_role: col.materialRole ?? undefined,
        });
        if (res.data.status === "needs_confirmation" && res.data.matches[0]) {
          pending.push({ expId, matchId: res.data.matches[0].id });
        }
      }
      await loadRows();
      onDataChanged();
      if (pending.length > 0) {
        setBulkConfirm({ col, value, pending });
        return;
      }
      setRangeSel(null);
      setBulkValue("");
    } finally {
      setSaving(false);
    }
  };

  const resolveBulkConfirm = async (resolution: "new" | "merge") => {
    if (!bulkConfirm) return;
    const { col, value, pending } = bulkConfirm;
    setBulkConfirm(null);
    setSaving(true);
    try {
      for (const { expId, matchId } of pending) {
        await projectsApi.quickEditField(projectId, expId, {
          node_key: col.nodeKey!, field: col.apiField, value,
          resolution, target_id: resolution === "merge" ? matchId : undefined,
          material_role: col.materialRole ?? undefined,
        });
      }
      await loadRows();
      onDataChanged();
    } finally {
      setSaving(false);
      setRangeSel(null);
      setBulkValue("");
    }
  };

  if (loading) {
    return <Box sx={{ display: "flex", justifyContent: "center", py: 4 }}><CircularProgress size={24} /></Box>;
  }

  return (
    <Box sx={{ position: "relative", userSelect: rangeSel ? "none" : undefined }}>
      {saving && (
        <Box sx={{ position: "absolute", top: 4, right: 4, zIndex: 1 }}><CircularProgress size={16} /></Box>
      )}
      {/* Fixed-height slot (always rendered) so the bulk toolbar appearing/disappearing never
          shifts the table below it \u2014 a layout shift mid-double-click would otherwise move the
          second click off its intended cell, since both clicks land at the same screen coordinates. */}
      <Box sx={{ minHeight: 40, mb: 1 }}>
      {rangeSel && rangeSel.expIds.size > 0 && (() => {
        const selCol = columns.find(c => c.key === rangeSel.colKey);
        return (
          <Paper elevation={3} sx={{ display: "inline-flex", alignItems: "center", gap: 1, px: 1.5, py: 0.5 }}>
            <Typography variant="caption">{rangeSel.expIds.size} selected</Typography>
            {selCol?.isBoolean ? (
              <>
                <Button size="small" color="success" onClick={() => { void applyBulkValue("true"); }}>Set True</Button>
                <Button size="small" color="error" onClick={() => { void applyBulkValue("false"); }}>Set False</Button>
              </>
            ) : (
              <>
                <TextField
                  size="small" variant="standard" placeholder="value" value={bulkValue}
                  onChange={(e) => setBulkValue(e.target.value)}
                  sx={{ width: 100, "& input": { fontSize: 12 } }}
                />
                <Button size="small" variant="contained" onClick={() => { void applyBulkValue(bulkValue); }}>Apply</Button>
              </>
            )}
            <Button size="small" onClick={() => setRangeSel(null)}>Clear</Button>
          </Paper>
        );
      })()}
      </Box>
      <TableContainer component={Paper} variant="outlined" sx={{ overflowX: "auto", maxHeight: "60vh" }}>
        <Table size="small" stickyHeader sx={{ "& td, & th": { fontSize: 11, whiteSpace: "nowrap", px: 1 } }}>
          <TableHead>
            <TableRow>
              <TableCell sx={{ position: "sticky", left: 0, zIndex: 3, bgcolor: "background.paper", fontWeight: 700, width: 32 }}>
                #
              </TableCell>
              <TableCell sx={{ position: "sticky", left: 32, zIndex: 3, bgcolor: "background.paper", fontWeight: 700 }}>
                experiment_id
              </TableCell>
              {columns.map(col => (
                <TableCell key={col.key} sx={{ fontWeight: 700, color: col.editable ? "text.primary" : "text.secondary" }}>
                  {col.field}
                </TableCell>
              ))}
              <TableCell sx={{ fontWeight: 700 }}>Actions</TableCell>
            </TableRow>
          </TableHead>
          <TableBody>
            {experiments.length === 0 ? (
              <TableRow>
                <TableCell colSpan={columns.length + 3} align="center" sx={{ py: 3, color: "text.secondary" }}>
                  No experiments
                </TableCell>
              </TableRow>
            ) : experiments.map((exp, idx) => (
              <TableRow
                key={exp.experiment_id}
                hover
                selected={exp.experiment_id === selectedExpId}
                sx={{ cursor: "pointer" }}
                onClick={() => onRowClick(exp)}
              >
                <TableCell sx={{
                  position: "sticky", left: 0, zIndex: 1,
                  bgcolor: (theme) => exp.experiment_id === selectedExpId
                    ? (theme.palette.mode === "dark" ? "#1e3a5f" : "#e3f2fd")
                    : theme.palette.background.paper,
                }}>
                  {idx + 1}
                </TableCell>
                <TableCell sx={{
                  position: "sticky", left: 32, zIndex: 1,
                  bgcolor: (theme) => exp.experiment_id === selectedExpId
                    ? (theme.palette.mode === "dark" ? "#1e3a5f" : "#e3f2fd")
                    : theme.palette.background.paper,
                  fontFamily: "monospace",
                }}>
                  {exp.experiment_id.slice(0, 8)}…
                </TableCell>
                {columns.map(col => {
                  const val = rows[exp.experiment_id]?.[col.key];
                  const isEditing = editing?.expId === exp.experiment_id && editing.col.key === col.key;
                  const inRange = rangeSel?.colKey === col.key && rangeSel.expIds.has(exp.experiment_id);
                  return (
                    <TableCell
                      key={col.key}
                      onClick={(e) => { if (col.editable) e.stopPropagation(); }}
                      onMouseDown={(e) => { if (col.editable) { e.stopPropagation(); if (!isEditing) startRangeDrag(col, exp.experiment_id, idx); } }}
                      onMouseEnter={() => { if (col.editable && !isEditing) extendRangeDrag(col, idx); }}
                      onDoubleClick={(e) => { if (col.editable && !isEditing) { e.stopPropagation(); startEdit(exp.experiment_id, col); } }}
                      sx={{
                        color: col.editable ? "text.primary" : "text.disabled",
                        cursor: col.editable ? "text" : "default",
                        bgcolor: inRange ? "action.selected" : undefined,
                        outline: inRange ? "1px solid" : undefined,
                        outlineColor: inRange ? "primary.main" : undefined,
                      }}
                    >
                      {isEditing ? (
                        col.isBoolean ? (
                          <Select
                            size="small" variant="standard" autoFocus open
                            value={draftValue}
                            onChange={(e) => { setDraftValue(e.target.value); void commitEdit(e.target.value); }}
                            onClose={() => setEditing(null)}
                            sx={{ fontSize: 11, minWidth: 64 }}
                          >
                            <MenuItem value="" sx={{ fontSize: 11 }}>—</MenuItem>
                            <MenuItem value="true" sx={{ fontSize: 11 }}>True</MenuItem>
                            <MenuItem value="false" sx={{ fontSize: 11 }}>False</MenuItem>
                          </Select>
                        ) : PATH_FIELD_NAMES.has(col.apiField) ? (
                          <Autocomplete
                            freeSolo autoFocus openOnFocus
                            size="small"
                            options={dataFilePaths}
                            value={draftValue}
                            onInputChange={(_e, newValue) => setDraftValue(newValue)}
                            onChange={(_e, newValue) => { if (newValue != null) void commitEdit(newValue); }}
                            onBlur={() => { void commitEdit(); }}
                            onKeyDown={(e) => {
                              if (e.key === "Escape") setEditing(null);
                            }}
                            sx={{ minWidth: 220 }}
                            renderInput={(params) => (
                              <TextField {...params} variant="standard" sx={{ "& input": { fontSize: 11, py: 0 } }} />
                            )}
                          />
                        ) : (
                          <TextField
                            size="small" variant="standard" autoFocus
                            value={draftValue}
                            onChange={(e) => setDraftValue(e.target.value)}
                            onBlur={() => { void commitEdit(); }}
                            onKeyDown={(e) => {
                              if (e.key === "Enter") { void commitEdit(); }
                              if (e.key === "Escape") setEditing(null);
                            }}
                            sx={{ "& input": { fontSize: 11, py: 0 } }}
                          />
                        )
                      ) : col.isBoolean && typeof val === "boolean" ? (
                        <Box component="span" sx={{
                          px: 0.75, py: 0.125, borderRadius: 1, fontSize: 10, fontWeight: 700, color: "common.white",
                          bgcolor: val ? "success.main" : "error.main",
                        }}>
                          {val ? "True" : "False"}
                        </Box>
                      ) : (
                        val != null && val !== "" ? String(val) : "—"
                      )}
                    </TableCell>
                  );
                })}
                <TableCell align="center" onClick={(e) => e.stopPropagation()} sx={{ whiteSpace: "nowrap" }}>
                  <Tooltip title="Copy">
                    <IconButton size="small" onClick={() => onCopy(exp)}>
                      <ContentCopyIcon sx={{ fontSize: 13 }} />
                    </IconButton>
                  </Tooltip>
                  <Tooltip title="Edit">
                    <IconButton size="small" onClick={() => onEdit(exp)}>
                      <EditIcon fontSize="small" />
                    </IconButton>
                  </Tooltip>
                  <Tooltip title="Delete">
                    <IconButton size="small" color="error" onClick={() => onDelete(exp.experiment_id)}>
                      <DeleteIcon fontSize="small" />
                    </IconButton>
                  </Tooltip>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </TableContainer>

      <Dialog open={!!confirmState} onClose={() => setConfirmState(null)} maxWidth="sm" fullWidth>
        <DialogTitle>既存の{confirmState?.col.section}レコードと一致</DialogTitle>
        <DialogContent>
          <Typography variant="body2">
            編集後の内容と完全に一致する既存の{confirmState?.col.section}レコードが見つかりました。
            新規IDを発行して更新しますか、それとも既存のレコードに合わせますか？
          </Typography>
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setConfirmState(null)}>キャンセル</Button>
          <Button onClick={() => { void resolveConfirm("new"); }}>新規作成</Button>
          <Button
            variant="contained"
            onClick={() => { void resolveConfirm("merge", confirmState?.matches[0]?.id); }}
          >
            既存に合わせる
          </Button>
        </DialogActions>
      </Dialog>

      <Dialog open={!!bulkConfirm} onClose={() => { setBulkConfirm(null); setRangeSel(null); }} maxWidth="sm" fullWidth>
        <DialogTitle>既存の{bulkConfirm?.col.section}レコードと一致</DialogTitle>
        <DialogContent>
          <Typography variant="body2">
            選択した{bulkConfirm?.pending.length}件が、編集後の内容と完全に一致する既存の{bulkConfirm?.col.section}レコードを持っています。
            これら全てについて、新規IDを発行して更新しますか、それとも既存のレコードに合わせますか？
          </Typography>
        </DialogContent>
        <DialogActions>
          <Button onClick={() => { setBulkConfirm(null); setRangeSel(null); }}>キャンセル</Button>
          <Button onClick={() => { void resolveBulkConfirm("new"); }}>全て新規作成</Button>
          <Button variant="contained" onClick={() => { void resolveBulkConfirm("merge"); }}>全て既存に合わせる</Button>
        </DialogActions>
      </Dialog>
    </Box>
  );
}
