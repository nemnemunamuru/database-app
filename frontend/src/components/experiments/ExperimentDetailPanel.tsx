import { Fragment, useState, useEffect, useRef } from "react";
import {
  Box, Chip, Divider, IconButton, Paper, Snackbar, Alert, Tooltip, Typography,
} from "@mui/material";
import CloseIcon from "@mui/icons-material/Close";
import EditIcon from "@mui/icons-material/Edit";
import VisibilityIcon from "@mui/icons-material/Visibility";
import VisibilityOffIcon from "@mui/icons-material/VisibilityOff";
import WifiTetheringIcon from "@mui/icons-material/WifiTethering";
import WifiTetheringOffIcon from "@mui/icons-material/WifiTetheringOff";
import CheckCircleIcon from "@mui/icons-material/CheckCircle";
import { useOct } from "../../context/OctContext";
import type { ExperimentDetail } from "../../api/experiments";
import type { Candidate } from "../masters/EntityCrud";
import {
  buildGalvanoSystemSection,
  buildWeldingConditionSection,
  buildExperimentMaterialSection,
  buildShieldingConditionSection,
  buildResultSection,
  buildObservationSection,
  buildFileSection,
  f as _f,
} from "../common/detailTreeBuilders";

// ── Tree types ───────────────────────────────────────────────────
export type TItem = { label: React.ReactNode; value?: React.ReactNode; children?: TItem[] };

function filterTree(items: TItem[], hideEmpty: boolean): TItem[] {
  if (!hideEmpty) return items;
  return items.flatMap(item => {
    if (item.children) {
      const filtered = filterTree(item.children, hideEmpty);
      if (filtered.length === 0) return [];
      return [{ ...item, children: filtered }];
    }
    const isEmpty =
      item.value === "—" ||
      item.value == null ||
      item.value === "" ||
      item.value === "null" ||
      item.value === "undefined";
    return isEmpty ? [] : [item];
  });
}

export function TreeBlock({ items, depth = 0, hideEmpty, candidatesMap = {} }: {
  items: TItem[]; depth?: number; hideEmpty?: boolean; candidatesMap?: Record<string, Candidate[]>;
}) {
  const visible = filterTree(items, !!hideEmpty);
  return (
    <>
      {visible.map((item, i) => {
        const isLast   = i === visible.length - 1;
        const hasKids  = !!item.children?.length;
        const isHeader = hasKids && item.value === undefined;

        const labelKey = typeof item.label === "string" ? item.label : null;
        const rawValue = typeof item.value === "string" ? item.value : null;
        let displayValue: React.ReactNode = item.value;
        if (labelKey && rawValue && candidatesMap[labelKey]) {
          const cand = candidatesMap[labelKey].find(c => c.label === rawValue);
          if (cand?.color) {
            displayValue = (
              <Chip label={cand.label} size="small"
                sx={{ bgcolor: cand.color, color: "#fff", fontWeight: 700, height: 20, fontSize: 11, borderRadius: "10px" }} />
            );
          }
        }
        let labelDisplay: React.ReactNode = item.label;
        if (isHeader && typeof item.label === "string") {
          for (const cands of Object.values(candidatesMap)) {
            const cand = cands.find(c => c.label === item.label);
            if (cand?.color) {
              labelDisplay = (
                <Chip label={cand.label} size="small"
                  sx={{ bgcolor: cand.color, color: "#fff", fontWeight: 700, height: 20, fontSize: 11, borderRadius: "10px" }} />
              );
              break;
            }
          }
        }

        return (
          <Fragment key={i}>
            <Box sx={{ display: "flex", alignItems: "center", pl: `${depth * 14}px`, py: 0.2 }}>
              {depth > 0 && (
                <Box component="span" sx={{ color: "text.disabled", fontSize: 11, mr: 0.3, flexShrink: 0, fontFamily: "monospace", lineHeight: "20px" }}>
                  {isLast ? "└ " : "├ "}
                </Box>
              )}
              <Box sx={{
                fontSize: 11,
                fontWeight: isHeader ? 700 : 400,
                color: isHeader ? "primary.main" : "text.secondary",
                mr: 0.5, flexShrink: 0,
                minWidth: isHeader ? undefined : 175,
                display: "flex", alignItems: "center",
              }}>
                {labelDisplay}
              </Box>
              {item.value !== undefined && (
                <Box sx={{ fontSize: 11, color: "text.primary", wordBreak: "break-all", display: "flex", alignItems: "center", flexWrap: "wrap" }}>
                  {displayValue}
                </Box>
              )}
            </Box>
            {hasKids && <TreeBlock items={item.children!} depth={depth + 1} hideEmpty={hideEmpty} candidatesMap={candidatesMap} />}
          </Fragment>
        );
      })}
    </>
  );
}

// ── Detail panel ──────────────────────────────────────────────────────────────
export function DetailPanel({
  detail, onEdit, onClose, onOctReceived, candidatesMap, extraExpCols = [], projectData, showOctButton = false,
}: {
  detail: ExperimentDetail;
  onEdit: () => void;
  onClose: () => void;
  onOctReceived?: () => void;
  candidatesMap: Record<string, Candidate[]>;
  /** Ordered list of non-PK column defs for the EXPERIMENT table (from column_defs). */
  extraExpCols?: { column_name: string; is_id?: string }[];
  /** Raw project object (all columns). When provided the PROJECT section is built dynamically. */
  projectData?: Record<string, any>;
  /** Show OCT Remote Mode button. Should be true only in New Project context. */
  showOctButton?: boolean;
}) {
  const [hideEmpty, setHideEmpty] = useState(false);

  // ── OCT Remote Mode ──────────────────────────────────────────────────────
  const [remoteMode, setRemoteMode] = useState(false);
  const [octReceived, setOctReceived] = useState(false);
  const [octSnack, setOctSnack] = useState(false);
  const pollRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const { setOctWaiting } = useOct();
  const remoteModeRef = useRef(false);

  useEffect(() => {
    remoteModeRef.current = remoteMode;
  }, [remoteMode]);

  // 実験が切り替わったらリセット
  useEffect(() => {
    const deactivateServer = () => {
      if (remoteModeRef.current) {
        fetch("/api/oct/activate", { method: "DELETE" }).catch(() => {});
        remoteModeRef.current = false;
      }
    };
    deactivateServer();
    // eslint-disable-next-line react-hooks/set-state-in-effect -- intentional: reset OCT state when the displayed experiment changes
    setRemoteMode(false);
    setOctReceived(false);
    setOctWaiting(false);
    if (pollRef.current) { clearInterval(pollRef.current); pollRef.current = null; }
    return deactivateServer;
  }, [detail.experiment_id, setOctWaiting]);

  // コンポーネントアンマウント時
  useEffect(() => {
    return () => {
      if (remoteModeRef.current) {
        fetch("/api/oct/activate", { method: "DELETE" }).catch(() => {});
        remoteModeRef.current = false;
      }
      setOctWaiting(false);
      if (pollRef.current) clearInterval(pollRef.current);
    };
  }, [setOctWaiting]);

  // ポーリング
  useEffect(() => {
    if (!remoteMode) return;
    pollRef.current = setInterval(async () => {
      try {
        const res = await fetch("/api/oct/status");
        const data = await res.json();
        if (data.received) {
          setOctReceived(true);
          setRemoteMode(false);
          remoteModeRef.current = false;
          fetch("/api/oct/activate", { method: "DELETE" }).catch(() => {});
          setOctWaiting(false);
          setOctSnack(true);
          if (pollRef.current) { clearInterval(pollRef.current); pollRef.current = null; }
          onOctReceived?.();
        }
      } catch (_) { /* ignore transient polling errors */ }
    }, 1000);
    return () => { if (pollRef.current) { clearInterval(pollRef.current); pollRef.current = null; } };
  }, [remoteMode, onOctReceived, setOctWaiting]);

  const handleActivate = async () => {
    try {
      const params = detail.project_id ? `?project_id=${encodeURIComponent(detail.project_id)}` : "";
      const res = await fetch(`/api/oct/activate/${detail.experiment_id}${params}`, { method: "POST" });
      if (!res.ok) {
        const body = await res.text().catch(() => "");
        throw new Error(`HTTP ${res.status}: ${body}`);
      }
      remoteModeRef.current = true;
      setRemoteMode(true);
      setOctWaiting(true);
      setOctReceived(false);
    } catch (e: any) {
      const msg = String(e?.message ?? e);
      if (msg.includes("Failed to fetch") || msg.includes("fetch")) {
        alert("バックエンドサーバーに接続できません。\nuvicorn が起動しているか確認してください（port 8000）。");
      } else {
        alert(`OCT待受の開始に失敗しました。\n${msg}`);
      }
    }
  };
  const handleDeactivate = async () => {
    remoteModeRef.current = false;
    await fetch("/api/oct/activate", { method: "DELETE" });
    setRemoteMode(false);
    setOctWaiting(false);
  };

  const gs  = detail.galvano_system;
  const wc  = detail.welding_condition;
  const emList = Array.isArray(detail.experiment_material) ? detail.experiment_material : (detail.experiment_material ? [detail.experiment_material] : []);
  const sc  = detail.shielding_condition;
  const res = detail.result;
  const obs = detail.observation;
  const fil = detail.file;

  // Build PROJECT children dynamically from projectData (same loop-over-properties
  // approach as EntityCrud.handleRowClick) or fall back to flat detail fields.
  const projectChildren: TItem[] = (() => {
    const src: Record<string, any> = projectData ?? {
      project_id:   detail.project_id,
      project_name: detail.project_name,
      remarks:      (detail as any).project_remarks,
    };
    return Object.entries(src)
      .filter(([key]) => !key.startsWith("_"))
      .map(([key, val]) => ({ label: key, value: val != null ? String(val) : null }));
  })();

  const sections: TItem[] = [
    {
      label: "PROJECT",
      children: projectChildren,
    },
    buildGalvanoSystemSection(gs),
    buildWeldingConditionSection(wc),
    buildExperimentMaterialSection(emList),
    buildShieldingConditionSection(sc),
    buildResultSection(res),
    buildObservationSection(obs),
    buildFileSection(fil),
  ];

  // Append dynamic EXPERIMENT columns (from Settings) that aren't already shown
  const staticExpKeys = new Set([
    "experiment_id", "galvano_system_id", "welding_condition_id", "experiment_material_id",
    "shielding_condition_id", "result_id", "observation_id", "file_id",
    "project_id", "project_name", "project_remarks", "remarks",
    "created_datetime", "updated_datetime",
    "galvano_system", "welding_condition", "experiment_material",
    "shielding_condition", "result", "observation", "file",
  ]);
  const dynamicExpItems: TItem[] = extraExpCols
    .filter(c => c.is_id !== "pk" && !staticExpKeys.has(c.column_name))
    .map(c => ({ label: c.column_name, value: _f((detail as any)[c.column_name]) }))
    .filter(item => item.value != null);
  if (dynamicExpItems.length > 0) {
    sections.push({ label: "EXPERIMENT (custom)", children: dynamicExpItems });
  }

  return (
    <>
    <Paper elevation={3} sx={{ minWidth: 300 }}>
      {/* Sticky header: stays reachable even when the tree below is very tall (many copies) */}
      <Box sx={{
        position: "sticky", top: 0, zIndex: 2, bgcolor: "background.paper",
        display: "flex", justifyContent: "space-between", alignItems: "center",
        px: 1.5, pt: 1.5, pb: 0.5,
      }}>
        <Typography variant="caption" color="text.secondary" noWrap sx={{ maxWidth: 180, fontSize: 10, fontFamily: "monospace" }}>
          {detail.experiment_id}
        </Typography>
        <Box sx={{ display: "flex", gap: 0.3, alignItems: "center" }}>
          {/* OCT 待受ボタン */}
          {showOctButton && (
          <Tooltip title={
            octReceived ? "OCT データ受信済み" :
            remoteMode  ? "OCT 待受中… (クリックで停止)" :
                          "OCT 待受 ON"
          }>
            <IconButton
              size="small"
              onClick={remoteMode ? handleDeactivate : handleActivate}
              sx={{ color: octReceived ? "success.main" : remoteMode ? "#9c27b0" : "action.active" }}
            >
              {octReceived
                ? <CheckCircleIcon sx={{ fontSize: 14 }} />
                : remoteMode
                  ? <WifiTetheringIcon sx={{ fontSize: 14 }} />
                  : <WifiTetheringOffIcon sx={{ fontSize: 14 }} />}
            </IconButton>
          </Tooltip>
          )}
          <Tooltip title={hideEmpty ? "Show empty values" : "Hide empty values"}>
            <IconButton size="small" onClick={() => setHideEmpty(h => !h)} color={hideEmpty ? "primary" : "default"}>
              {hideEmpty ? <VisibilityOffIcon sx={{ fontSize: 14 }} /> : <VisibilityIcon sx={{ fontSize: 14 }} />}
            </IconButton>
          </Tooltip>
          <Tooltip title="Open in Edit tab">
            <IconButton size="small" onClick={onEdit}><EditIcon sx={{ fontSize: 14 }} /></IconButton>
          </Tooltip>
          <IconButton size="small" onClick={onClose}><CloseIcon sx={{ fontSize: 14 }} /></IconButton>
        </Box>
      </Box>
      <Divider />
      <Box sx={{ px: 1.5, pt: 1, pb: 1.5 }}>
        {sections.map((sec, i) => (
          <Fragment key={i}>
            {i > 0 && <Divider sx={{ my: 0.8 }} />}
            <TreeBlock items={[sec]} depth={0} hideEmpty={hideEmpty} candidatesMap={candidatesMap} />
          </Fragment>
        ))}
      </Box>
    </Paper>

    {/* OCT 受信完了 Snackbar */}
    <Snackbar
      open={octSnack}
      autoHideDuration={5000}
      onClose={() => setOctSnack(false)}
      anchorOrigin={{ vertical: "bottom", horizontal: "center" }}
    >
      <Alert severity="success" onClose={() => setOctSnack(false)} sx={{ fontSize: 13 }}>
        OCT データを受信しました。詳細を再読み込みして確認してください。
      </Alert>
    </Snackbar>
    </>
  );
}
