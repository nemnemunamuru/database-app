/**
 * ProjectMastersTab
 *
 * MasterPage-style CRUD grid, scoped to a single project's own draft DB
 * instead of the shared main DB. Mirrors MasterPage's tab/sub-tab grouping.
 * FK fields are shown as plain editable text (the raw UUID) rather than the
 * rich cross-DB picker, since FK candidate lists in MasterPage are hardcoded
 * to the main DB.
 */
import { useEffect, useMemo, useState } from "react";
import { Box, Button, Tab, Tabs } from "@mui/material";
import { useTheme } from "@mui/material/styles";
import { EntityCrud } from "../masters/EntityCrud";
import type { FieldDef } from "../masters/EntityCrud";
import {
  projectCrud, projectDynParamsApi,
  columnDefsTableApi, trajectoryTypeDefsApi,
} from "../../api/masters";
import type { TrajectoryTypeDef } from "../../api/masters";
import { projectsApi } from "../../api/projects";
import {
  PROJECT_FIELDS, GALVANO_FIELDS, FTHETA_FIELDS, OPTICS_COMBINED_FIELDS, LASER_DEVICE_FIELDS,
  LASER_BEAM_COMBINED_FIELDS, DOE_FIELDS, WELDING_FIELDS, TRAJECTORY_SET_FIELDS,
  MAIN_TRAJECTORY_FIELDS, LINE_PARAMETER_FIELDS, SUB_TRAJECTORY_FIELDS,
  WOBBLING_PARAMETER_FIELDS, EXPERIMENT_MATERIAL_FIELDS, MATERIAL_STATE_FIELDS,
  MATERIAL_FIELDS, SHIELDING_FIELDS, RESULT_FIELDS, OBSERVATION_FIELDS, FILE_FIELDS,
} from "../masters/fieldDefs";
import { tabAccentColor } from "../common/tabColors";

/** FK fields rely on main-DB-only candidate lists (IdPickerDialog's FK_CONFIG),
 *  so within a project's own DB they're shown as plain editable id text instead. */
function toProjectFields(fields: FieldDef[]): FieldDef[] {
  return fields.map(f => f.type === "fk"
    ? { key: f.key, label: f.label, type: "text", hideInTable: f.hideInTable }
    : f);
}

function ProjectDynParamCrud({ projectId, title, slug, pkCol }: {
  projectId: string; title: string; slug: string; pkCol: string;
}) {
  const tableUpper = slug.replace(/-/g, "_").toUpperCase();
  const [fields, setFields] = useState<FieldDef[]>([]);
  useEffect(() => {
    columnDefsTableApi(tableUpper).list().then(r => {
      const defs = (r.data as any[]).filter(c => c.is_id !== "pk" && c.is_id !== "fk");
      setFields(defs.length ? defs.map((c: any) => ({
        key: c.column_name,
        label: c.column_name + (c.unit ? ` [${c.unit}]` : ""),
        type: c.data_type === "float" || c.data_type === "integer" ? "number" : "text",
      })) : []);
    }).catch(() => {});
  }, [tableUpper]);

  const api = projectDynParamsApi(projectId, slug);
  return <EntityCrud title={title} fields={fields} pkField={pkCol} api={api} />;
}

export default function ProjectMastersTab({ projectId }: { projectId: string }) {
  const [tab, setTab] = useState(0);
  const [subTab0, setSubTab0] = useState(0); // GALVANO_SYSTEM sub-tabs
  const [subTab1, setSubTab1] = useState(0); // WELDING_CONDITION sub-tabs
  const [subTab2, setSubTab2] = useState(0); // EXPERIMENT_MATERIAL sub-tabs
  const [trajectoryTypeDefs, setTrajectoryTypeDefs] = useState<TrajectoryTypeDef[]>([]);

  useEffect(() => {
    trajectoryTypeDefsApi.list().then(r => setTrajectoryTypeDefs(Array.isArray(r.data) ? r.data : [])).catch(() => {});
  }, []);

  const mainDynDefs = useMemo(
    () => trajectoryTypeDefs.filter(d => d.parent === "main" && d.param_table !== "line_parameter"),
    [trajectoryTypeDefs],
  );
  const subDynDefs = useMemo(
    () => trajectoryTypeDefs.filter(d => d.parent === "sub" && d.param_table !== "wobbling_parameter"),
    [trajectoryTypeDefs],
  );

  const api = useMemo(() => ({
    project:             projectCrud(projectId, "projects"),
    galvanoSystems:      projectCrud(projectId, "galvano-systems"),
    ftheta:              projectCrud(projectId, "ftheta"),
    optics:              projectCrud(projectId, "optics"),
    laserDevices:        projectCrud(projectId, "laser-devices"),
    laserBeams:          projectCrud(projectId, "laser-beams"),
    doe:                 projectCrud(projectId, "doe"),
    weldingConditions:   projectCrud(projectId, "welding-conditions"),
    trajectorySets:      projectCrud(projectId, "trajectory-sets"),
    mainTrajectories:    projectCrud(projectId, "main-trajectories"),
    lineParameters:      projectCrud(projectId, "line-parameters"),
    subTrajectories:     projectCrud(projectId, "sub-trajectories"),
    wobblingParameters:  projectCrud(projectId, "wobbling-parameters"),
    experimentMaterials: projectCrud(projectId, "experiment-materials"),
    materialStates:      projectCrud(projectId, "material-states"),
    materials:           projectCrud(projectId, "materials"),
    shieldingConditions: projectCrud(projectId, "shielding-conditions"),
    results:             projectCrud(projectId, "results"),
    observations:        projectCrud(projectId, "observations"),
    files:               projectCrud(projectId, "files"),
  }), [projectId]);

  const fields = useMemo(() => ({
    project:            toProjectFields(PROJECT_FIELDS),
    galvano:            toProjectFields(GALVANO_FIELDS),
    ftheta:             toProjectFields(FTHETA_FIELDS),
    optics:             toProjectFields(OPTICS_COMBINED_FIELDS),
    laserDevice:        toProjectFields(LASER_DEVICE_FIELDS),
    laserBeam:          toProjectFields(LASER_BEAM_COMBINED_FIELDS),
    doe:                toProjectFields(DOE_FIELDS),
    welding:            toProjectFields(WELDING_FIELDS),
    trajectorySet:      toProjectFields(TRAJECTORY_SET_FIELDS),
    mainTrajectory:     toProjectFields(MAIN_TRAJECTORY_FIELDS),
    lineParameter:      toProjectFields(LINE_PARAMETER_FIELDS),
    subTrajectory:      toProjectFields(SUB_TRAJECTORY_FIELDS),
    wobblingParameter:  toProjectFields(WOBBLING_PARAMETER_FIELDS),
    experimentMaterial: toProjectFields(EXPERIMENT_MATERIAL_FIELDS),
    materialState:      toProjectFields(MATERIAL_STATE_FIELDS),
    material:           toProjectFields(MATERIAL_FIELDS),
    shielding:          toProjectFields(SHIELDING_FIELDS),
    result:             toProjectFields(RESULT_FIELDS),
    observation:        toProjectFields(OBSERVATION_FIELDS),
    file:               toProjectFields(FILE_FIELDS),
  }), []);

  const { palette } = useTheme();
  const c = (hex: string) => tabAccentColor(hex, palette.mode);

  const handleDeleteAllUnused = async () => {
    const preview = await projectsApi.previewUnusedMasters(projectId);
    if (preview.data.total === 0) {
      alert("No unused IDs found.");
      return;
    }
    const breakdown = Object.entries(preview.data.counts).map(([k, v]) => `  ${k}: ${v}`).join("\n");
    if (!confirm(`Delete ${preview.data.total} ID(s) not linked to any experiment?\n\n${breakdown}`)) return;
    const res = await projectsApi.deleteUnusedMasters(projectId);
    alert(`Deleted ${res.data.total} unused ID(s).`);
  };

  return (
    <Box>
      <Box sx={{ display: "flex", justifyContent: "flex-end", mb: 1 }}>
        <Button size="small" variant="outlined" color="warning" onClick={() => { void handleDeleteAllUnused(); }}>
          Delete all unused IDs
        </Button>
      </Box>
      <Tabs value={tab} onChange={(_, v) => setTab(v)} sx={{ mb: 2 }} variant="scrollable" scrollButtons="auto">
        <Tab label="PROJECT"              sx={{ color: c("#26a69a"), fontWeight: 700, '&.Mui-selected': { color: c("#26a69a") } }} />
        <Tab label="GALVANO_SYSTEM"       sx={{ color: c("#6a1b9a"), fontWeight: 700, '&.Mui-selected': { color: c("#6a1b9a") } }} />
        <Tab label="WELDING_CONDITION"    sx={{ color: c("#2e7d32"), fontWeight: 700, '&.Mui-selected': { color: c("#2e7d32") } }} />
        <Tab label="EXPERIMENT_MATERIAL"  sx={{ color: c("#00695c"), fontWeight: 700, '&.Mui-selected': { color: c("#00695c") } }} />
        <Tab label="SHIELDING_CONDITION"  sx={{ color: c("#5d4037"), fontWeight: 700, '&.Mui-selected': { color: c("#5d4037") } }} />
        <Tab label="RESULT"               sx={{ color: c("#ad1457"), fontWeight: 700, '&.Mui-selected': { color: c("#ad1457") } }} />
        <Tab label="OBSERVATION"          sx={{ color: c("#0277bd"), fontWeight: 700, '&.Mui-selected': { color: c("#0277bd") } }} />
        <Tab label="FILE"                 sx={{ color: c("#37474f"), fontWeight: 700, '&.Mui-selected': { color: c("#37474f") } }} />
      </Tabs>

      <Box sx={{ display: tab === 0 ? "" : "none" }}>
        <EntityCrud title="PROJECT" fields={fields.project} pkField="project_id" api={api.project} />
      </Box>

      <Box sx={{ display: tab === 1 ? "" : "none" }}>
        <Tabs value={subTab0} onChange={(_, v) => setSubTab0(v)} sx={{ mb: 2 }} variant="scrollable" scrollButtons="auto">
          <Tab label="GALVANO_SYSTEM" />
          <Tab label="FTHETA" />
          <Tab label="OPTICS" />
          <Tab label="LASER_DEVICE" />
          <Tab label="LASER_BEAM" />
          <Tab label="DOE" />
        </Tabs>
        <Box sx={{ display: subTab0 === 0 ? "" : "none" }}><EntityCrud title="GALVANO_SYSTEM" fields={fields.galvano} pkField="galvano_system_id" api={api.galvanoSystems} /></Box>
        <Box sx={{ display: subTab0 === 1 ? "" : "none" }}><EntityCrud title="FTHETA" fields={fields.ftheta} pkField="ftheta_id" api={api.ftheta} /></Box>
        <Box sx={{ display: subTab0 === 2 ? "" : "none" }}><EntityCrud title="OPTICS" fields={fields.optics} pkField="_id" api={api.optics} /></Box>
        <Box sx={{ display: subTab0 === 3 ? "" : "none" }}><EntityCrud title="LASER_DEVICE" fields={fields.laserDevice} pkField="laser_device_id" api={api.laserDevices} /></Box>
        <Box sx={{ display: subTab0 === 4 ? "" : "none" }}><EntityCrud title="LASER_BEAM" fields={fields.laserBeam} pkField="_id" api={api.laserBeams} /></Box>
        <Box sx={{ display: subTab0 === 5 ? "" : "none" }}><EntityCrud title="DOE" fields={fields.doe} pkField="doe_id" api={api.doe} /></Box>
      </Box>

      <Box sx={{ display: tab === 2 ? "" : "none" }}>
        <Tabs value={subTab1} onChange={(_, v) => setSubTab1(v)} sx={{ mb: 2 }} variant="scrollable" scrollButtons allowScrollButtonsMobile>
          <Tab label="WELDING_CONDITION" />
          <Tab label="TRAJECTORY_SET" />
          <Tab label="MAIN_TRAJECTORY" />
          {mainDynDefs.map(d => <Tab key={d.trajectory_type_def_id} label={d.param_table.toUpperCase()} />)}
          <Tab label="LINE_PARAMETER" />
          <Tab label="SUB_TRAJECTORY" />
          {subDynDefs.map(d => <Tab key={d.trajectory_type_def_id} label={d.param_table.toUpperCase()} />)}
          <Tab label="WOBBLING_PARAMETER" />
        </Tabs>
        <Box sx={{ display: subTab1 === 0 ? "" : "none" }}><EntityCrud title="WELDING_CONDITION" fields={fields.welding} pkField="welding_condition_id" api={api.weldingConditions} /></Box>
        <Box sx={{ display: subTab1 === 1 ? "" : "none" }}><EntityCrud title="TRAJECTORY_SET" fields={fields.trajectorySet} pkField="trajectory_set_id" api={api.trajectorySets} /></Box>
        <Box sx={{ display: subTab1 === 2 ? "" : "none" }}><EntityCrud title="MAIN_TRAJECTORY" fields={fields.mainTrajectory} pkField="main_trajectory_id" api={api.mainTrajectories} /></Box>
        {mainDynDefs.map((d, i) => {
          const tabIdx = 3 + i;
          const slug = d.param_table.replace(/_/g, "-");
          return (
            <Box key={d.trajectory_type_def_id} sx={{ display: subTab1 === tabIdx ? "" : "none" }}>
              <ProjectDynParamCrud projectId={projectId} title={d.param_table.toUpperCase()} slug={slug} pkCol={d.pk_col} />
            </Box>
          );
        })}
        <Box sx={{ display: subTab1 === 3 + mainDynDefs.length ? "" : "none" }}>
          <EntityCrud title="LINE_PARAMETER" fields={fields.lineParameter} pkField="main_trajectory_type_parameter_id" api={api.lineParameters} />
        </Box>
        <Box sx={{ display: subTab1 === 4 + mainDynDefs.length ? "" : "none" }}>
          <EntityCrud title="SUB_TRAJECTORY" fields={fields.subTrajectory} pkField="sub_trajectory_id" api={api.subTrajectories} />
        </Box>
        {subDynDefs.map((d, i) => {
          const tabIdx = 5 + mainDynDefs.length + i;
          const slug = d.param_table.replace(/_/g, "-");
          return (
            <Box key={d.trajectory_type_def_id} sx={{ display: subTab1 === tabIdx ? "" : "none" }}>
              <ProjectDynParamCrud projectId={projectId} title={d.param_table.toUpperCase()} slug={slug} pkCol={d.pk_col} />
            </Box>
          );
        })}
        <Box sx={{ display: subTab1 === 5 + mainDynDefs.length + subDynDefs.length ? "" : "none" }}>
          <EntityCrud title="WOBBLING_PARAMETER" fields={fields.wobblingParameter} pkField="sub_trajectory_type_parameter_id" api={api.wobblingParameters} />
        </Box>
      </Box>

      <Box sx={{ display: tab === 3 ? "" : "none" }}>
        <Tabs value={subTab2} onChange={(_, v) => setSubTab2(v)} sx={{ mb: 2 }} variant="scrollable" scrollButtons="auto">
          <Tab label="EXPERIMENT_MATERIAL" />
          <Tab label="MATERIAL_STATE" />
          <Tab label="MATERIAL" />
        </Tabs>
        <Box sx={{ display: subTab2 === 0 ? "" : "none" }}><EntityCrud title="EXPERIMENT_MATERIAL" fields={fields.experimentMaterial} pkField="_id" api={api.experimentMaterials} /></Box>
        <Box sx={{ display: subTab2 === 1 ? "" : "none" }}><EntityCrud title="MATERIAL_STATE" fields={fields.materialState} pkField="material_state_id" api={api.materialStates} /></Box>
        <Box sx={{ display: subTab2 === 2 ? "" : "none" }}><EntityCrud title="MATERIAL" fields={fields.material} pkField="material_id" api={api.materials} /></Box>
      </Box>

      <Box sx={{ display: tab === 4 ? "" : "none" }}>
        <EntityCrud title="SHIELDING_CONDITION" fields={fields.shielding} pkField="shielding_condition_id" api={api.shieldingConditions} />
      </Box>

      <Box sx={{ display: tab === 5 ? "" : "none" }}>
        <EntityCrud title="RESULT" fields={fields.result} pkField="result_id" api={api.results} />
      </Box>

      <Box sx={{ display: tab === 6 ? "" : "none" }}>
        <EntityCrud title="OBSERVATION" fields={fields.observation} pkField="observation_id" api={api.observations} />
      </Box>

      <Box sx={{ display: tab === 7 ? "" : "none" }}>
        <EntityCrud title="FILE" fields={fields.file} pkField="file_id" api={api.files} />
      </Box>
    </Box>
  );
}
