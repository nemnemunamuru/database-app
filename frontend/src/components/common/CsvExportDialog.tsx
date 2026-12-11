import { useEffect, useMemo, useState } from "react";
import {
  Accordion, AccordionDetails, AccordionSummary, Box, Button, Checkbox,
  Dialog, DialogActions, DialogContent, DialogTitle, FormControl, FormControlLabel,
  InputLabel, MenuItem, Select, TextField, ToggleButton, ToggleButtonGroup, Typography,
} from "@mui/material";
import ExpandMoreIcon from "@mui/icons-material/ExpandMore";

export interface CsvPreset {
  name: string;
  columns: string[];
}

interface Props {
  open: boolean;
  columns: string[];
  initialSelected?: string[];
  title?: string;
  actionLabel?: string;
  onClose: () => void;
  onDownload: (columns: string[]) => Promise<void> | void;
  loadCommonPresets: () => Promise<CsvPreset[]>;
  saveCommonPresets: (presets: CsvPreset[]) => Promise<void>;
  loadProjectPresets?: () => Promise<CsvPreset[]>;
  saveProjectPresets?: (presets: CsvPreset[]) => Promise<void>;
}

const GROUPS: Array<[string, string, string[]]> = [
  ["EXPERIMENT", "experiment", ["experiment_id", "project_id", "project_name", "remarks", "created_", "updated_", "report_exists"]],
  ["GALVANO", "galvano_system", ["galvano_system"]],
  ["WELDING", "welding_condition", ["welding_condition"]],
  ["MATERIAL", "experiment_material", ["experiment_material"]],
  ["SHIELDING", "shielding_condition", ["shielding_condition"]],
  ["RESULT", "result", ["result"]],
  ["OBSERVATION", "observation", ["observation"]],
  ["FILE", "file", ["file"]],
];

function groupColumns(columns: string[]) {
  const remaining = new Set(columns);
  const groups = GROUPS.map(([label, key, prefixes]) => {
    const fields = columns.filter(column => prefixes.some(prefix => column.startsWith(prefix)));
    fields.forEach(field => remaining.delete(field));
    return { label, key, fields };
  }).filter(group => group.fields.length > 0);
  const other = columns.filter(column => remaining.has(column));
  if (other.length) groups.push({ label: "OTHER", key: "other", fields: other });
  return groups;
}

function isIdColumn(column: string) {
  return column === "experiment_id" || /(^|[._])[^.]*_id$/.test(column);
}

export default function CsvExportDialog({
  open, columns, initialSelected, title = "CSV export column selection", actionLabel = "Download", onClose, onDownload, loadCommonPresets, saveCommonPresets,
  loadProjectPresets, saveProjectPresets,
}: Props) {
  const [selected, setSelected] = useState<string[]>(columns);
  const [commonPresets, setCommonPresets] = useState<CsvPreset[]>([]);
  const [projectPresets, setProjectPresets] = useState<CsvPreset[]>([]);
  const [presetName, setPresetName] = useState("");
  const [scope, setScope] = useState<"common" | "project">("common");
  const [activePreset, setActivePreset] = useState("");
  const groups = useMemo(() => groupColumns(columns), [columns]);
  const projectEnabled = Boolean(loadProjectPresets && saveProjectPresets);

  useEffect(() => {
    if (!open) return;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- intentional: reset dialog's local form state each time it opens
    setSelected(initialSelected ? columns.filter(column => initialSelected.includes(column)) : columns);
    setPresetName("");
    setActivePreset("");
    setScope("common");
    Promise.all([
      loadCommonPresets(),
      projectEnabled ? loadProjectPresets!() : Promise.resolve([]),
    ]).then(([common, project]) => {
      setCommonPresets(common);
      setProjectPresets(project);
    }).catch(() => {
      setCommonPresets([]);
      setProjectPresets([]);
    });
  }, [open, columns, initialSelected, loadCommonPresets, loadProjectPresets, projectEnabled]);

  const toggleColumn = (column: string) => setSelected(current =>
    current.includes(column) ? current.filter(item => item !== column) : [...current, column]
  );
  const toggleGroup = (fields: string[]) => {
    const allSelected = fields.every(field => selected.includes(field));
    setSelected(current => allSelected
      ? current.filter(field => !fields.includes(field))
      : [...new Set([...current, ...fields])]
    );
  };
  const choosePreset = (value: string) => {
    setActivePreset(value);
    const [presetScope, name] = value.split(":", 2);
    const preset = (presetScope === "project" ? projectPresets : commonPresets).find(item => item.name === name);
    if (preset) setSelected(columns.filter(column => preset.columns.includes(column)));
  };
  const savePreset = async () => {
    const name = presetName.trim();
    if (!name) return;
    const setPresets = scope === "project" ? setProjectPresets : setCommonPresets;
    const save = scope === "project" ? saveProjectPresets : saveCommonPresets;
    if (!save) return;
    const current = scope === "project" ? projectPresets : commonPresets;
    const next = [...current.filter(item => item.name !== name), { name, columns: selected }];
    await save(next);
    setPresets(next);
    setActivePreset(`${scope}:${name}`);
    setPresetName("");
  };
  const deletePreset = async () => {
    if (!activePreset) return;
    const [presetScope, name] = activePreset.split(":", 2);
    const setPresets = presetScope === "project" ? setProjectPresets : setCommonPresets;
    const save = presetScope === "project" ? saveProjectPresets : saveCommonPresets;
    if (!save) return;
    const current = presetScope === "project" ? projectPresets : commonPresets;
    const next = current.filter(item => item.name !== name);
    await save(next);
    setPresets(next);
    setActivePreset("");
  };

  return (
    <Dialog open={open} onClose={onClose} maxWidth="md" fullWidth>
      <DialogTitle>{title}</DialogTitle>
      <DialogContent dividers>
        <Box sx={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 1, mb: 2 }}>
          <Button size="small" onClick={() => setSelected(columns)}>Select all</Button>
          <Button size="small" onClick={() => setSelected([])}>Clear all</Button>
          <Button size="small" onClick={() => setSelected(current => current.filter(column => !isIdColumn(column)))}>Exclude ID fields</Button>
          <Typography variant="body2" color="text.secondary" sx={{ ml: "auto" }}>Selected: {selected.length}</Typography>
        </Box>

        <Box sx={{ display: "grid", gridTemplateColumns: { xs: "1fr", sm: "minmax(0, 1fr) minmax(200px, 0.7fr)" }, gap: 1.5, mb: 2 }}>
          <FormControl size="small" fullWidth>
            <InputLabel id="csv-preset-label">Preset</InputLabel>
            <Select labelId="csv-preset-label" label="Preset" value={activePreset} onChange={event => choosePreset(event.target.value)}>
              <MenuItem value=""><em>Current selection</em></MenuItem>
              {commonPresets.map(preset => <MenuItem key={`common:${preset.name}`} value={`common:${preset.name}`}>Common: {preset.name}</MenuItem>)}
              {projectPresets.map(preset => <MenuItem key={`project:${preset.name}`} value={`project:${preset.name}`}>Project: {preset.name}</MenuItem>)}
            </Select>
          </FormControl>
          <Button size="small" color="error" disabled={!activePreset} onClick={deletePreset}>Delete preset</Button>
        </Box>

        <Box sx={{ display: "grid", gridTemplateColumns: { xs: "1fr", sm: "minmax(0, 1fr) auto auto" }, gap: 1, alignItems: "center", mb: 2 }}>
          <TextField size="small" label="Save current selection as" value={presetName} onChange={event => setPresetName(event.target.value)} />
          {projectEnabled && <ToggleButtonGroup size="small" exclusive value={scope} onChange={(_, value) => value && setScope(value)}><ToggleButton value="common">Common</ToggleButton><ToggleButton value="project">Project</ToggleButton></ToggleButtonGroup>}
          <Button size="small" variant="outlined" disabled={!presetName.trim()} onClick={savePreset}>Save preset</Button>
        </Box>

        {groups.map(group => {
          const allSelected = group.fields.every(field => selected.includes(field));
          const someSelected = !allSelected && group.fields.some(field => selected.includes(field));
          return (
            <Accordion key={group.key} disableGutters elevation={0} sx={{ border: 1, borderColor: "divider", mb: 0.75, "&:before": { display: "none" } }}>
              <AccordionSummary expandIcon={<ExpandMoreIcon />} sx={{ minHeight: 42, "& .MuiAccordionSummary-content": { my: 0.5, alignItems: "center" } }}>
                <Checkbox checked={allSelected} indeterminate={someSelected} onClick={event => { event.stopPropagation(); toggleGroup(group.fields); }} />
                <Typography sx={{ fontWeight: 600 }}>{group.label}</Typography>
                <Typography variant="body2" color="text.secondary" sx={{ ml: 1 }}>({group.fields.filter(field => selected.includes(field)).length}/{group.fields.length})</Typography>
              </AccordionSummary>
              <AccordionDetails sx={{ pt: 0 }}>
                {group.fields.map(column => <FormControlLabel key={column} control={<Checkbox checked={selected.includes(column)} onChange={() => toggleColumn(column)} />} label={column} sx={{ display: "flex", alignItems: "flex-start", m: 0, "& .MuiCheckbox-root": { pt: 0.25 }, "& .MuiFormControlLabel-label": { overflowWrap: "anywhere", lineHeight: 1.35, pt: 0.5 } }} />)}
              </AccordionDetails>
            </Accordion>
          );
        })}
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose}>Cancel</Button>
        <Button variant="contained" disabled={!selected.length} onClick={() => onDownload(selected)}>{actionLabel}</Button>
      </DialogActions>
    </Dialog>
  );
}
