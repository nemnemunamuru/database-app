/**
 * Shared FieldDef constants for the MasterPage (main DB) and ProjectMastersTab
 * (per-project DB) CRUD grids. Kept in their own module (not inside
 * MasterPage.tsx) so ProjectMastersTab.tsx doesn't statically pull in the
 * whole MasterPage page component, which would defeat its lazy-loading.
 */
import type { FieldDef } from "./EntityCrud";
import {
  laserDevicesApi, laserBeamsApi,
  fthetaApi, opticsApi, doeApi,
  trajectorySetsApi,
  mainTrajectoriesApi, subTrajectoriesApi,
  lineParametersApi, wobblingParametersApi,
  materialsApi, materialStatesApi,
} from "../../api/masters";

export const GALVANO_FIELDS: FieldDef[] = [
  { key: "galvano_type", label: "galvano_type", type: "text" },
  { key: "serial_number",    label: "serial_number",    type: "text" },
  { key: "main_diameter_um", label: "main_diameter_um", type: "number" },
  { key: "sub_diameter_um",  label: "sub_diameter_um",  type: "number" },
  { key: "oct_diameter_um",  label: "oct_diameter_um",  type: "number" },
  {
    key: "ftheta_id", label: "ftheta_id", type: "fk", hideInTable: true,
    fkApi: fthetaApi, fkPk: "ftheta_id",
    fkLabel: (o) => `${o.manufacturer ?? ""} ${o.model_name ?? ""} (${String(o.ftheta_id).slice(0, 6)})`,
  },
  {
    key: "optics_id", label: "optics_id", type: "fk", hideInTable: true,
    fkApi: opticsApi, fkPk: "optics_id",
    fkLabel: (o) => `${o.manufacturer ?? ""} (${String(o.optics_id).slice(0, 6)})`,
  },
  { key: "remarks", label: "remarks", type: "text" },
];

export const LASER_DEVICE_FIELDS: FieldDef[] = [
  { key: "manufacturer",  label: "manufacturer",  type: "text" },
  { key: "model_name",    label: "model_name",    type: "text" },
  { key: "serial_number", label: "serial_number", type: "text" },
  { key: "beam_structure",label: "beam_structure",type: "text" },
  {
    key: "laser_beam_id", label: "laser_beam_id", type: "fk", hideInTable: true,
    fkApi: laserBeamsApi, fkPk: "laser_beam_id",
    fkLabel: (o) => `${o.wavelength_nm ?? "?"}nm (${String(o.laser_beam_id).slice(0, 6)})`,
  },
  { key: "remarks", label: "remarks", type: "text" },
];

// LASER_BEAM flat view (1 row = 1 entry, composite PK: laser_beam_id + beam_type)
export const LASER_BEAM_COMBINED_FIELDS: FieldDef[] = [
  { key: "laser_beam_id",      label: "laser_beam_id",      type: "text" },
  { key: "beam_type", label: "beam_type", type: "text" },
  { key: "wavelength_nm",      label: "wavelength_nm",      type: "number" },
  { key: "numerical_aperture", label: "numerical_aperture", type: "number" },
  { key: "m2_value",           label: "m2_value",           type: "number" },
  { key: "bpp_mm_mrad",        label: "bpp_mm_mrad",        type: "number" },
  { key: "core_diameter_um",       label: "core_diameter_um",       type: "number" },
  { key: "ring_inner_diameter_um", label: "ring_inner_diameter_um", type: "number" },
  { key: "ring_outer_diameter_um", label: "ring_outer_diameter_um", type: "number" },
  { key: "remarks",                label: "remarks",                type: "text" },
];

export const FTHETA_FIELDS: FieldDef[] = [
  { key: "manufacturer",    label: "manufacturer",    type: "text" },
  { key: "model_name",      label: "model_name",      type: "text" },
  { key: "serial_number",   label: "serial_number",   type: "text" },
  { key: "ftheta_focal_mm", label: "ftheta_focal_mm", type: "number" },
  { key: "remarks",         label: "remarks",         type: "text" },
];

// OPTICS flat view (1 row = 1 entry, composite PK: optics_id + optics_role)
export const OPTICS_COMBINED_FIELDS: FieldDef[] = [
  { key: "optics_id",           label: "optics_id",           type: "text" },
  { key: "optics_role", label: "optics_role", type: "text" },
  { key: "manufacturer",        label: "manufacturer",        type: "text" },
  { key: "collimator_focal_mm", label: "collimator_focal_mm", type: "number" },
  { key: "serial_number",       label: "serial_number",       type: "text" },
  {
    key: "laser_device_id", label: "laser_device_id", type: "fk", hideInTable: true,
    fkApi: laserDevicesApi, fkPk: "laser_device_id",
    fkLabel: (o) => `${o.manufacturer ?? ""} ${o.model_name ?? ""} (${String(o.laser_device_id).slice(0, 6)})`,
  },
  {
    key: "doe_id", label: "doe_id", type: "fk", hideInTable: true,
    fkApi: doeApi, fkPk: "doe_id",
    fkLabel: (o) => `${o.manufacturer ?? ""} ${o.model_name ?? ""} (${String(o.doe_id).slice(0, 6)})`,
  },
  { key: "remarks",             label: "remarks",             type: "text" },
];

export const DOE_FIELDS: FieldDef[] = [
  { key: "manufacturer",  label: "manufacturer",  type: "text" },
  { key: "model_name",    label: "model_name",    type: "text" },
  { key: "serial_number", label: "serial_number", type: "text" },
  { key: "profile_shape", label: "profile_shape", type: "text" },
  { key: "remarks",       label: "remarks",       type: "text" },
];

export const WELDING_FIELDS: FieldDef[] = [
  { key: "main_power_w",           label: "main_power_w",           type: "number" },
  { key: "sub_power_w",            label: "sub_power_w",            type: "number" },
  { key: "welding_speed_mm_s",     label: "welding_speed_mm_s",     type: "number" },
  { key: "main_focus_offset_mm",   label: "main_focus_offset_mm",   type: "number" },
  { key: "sub_focus_offset_mm",    label: "sub_focus_offset_mm",    type: "number" },
  {
    key: "trajectory_set_id", label: "trajectory_set_id", type: "fk", hideInTable: true,
    fkApi: trajectorySetsApi, fkPk: "trajectory_set_id",
    fkLabel: (o) => `${o.trajectory_csv_path ?? ""} (${String(o.trajectory_set_id).slice(0, 6)})`,
  },
  { key: "remarks",                label: "remarks",                type: "text" },
];

export const TRAJECTORY_SET_FIELDS: FieldDef[] = [
  {
    key: "main_trajectory_id", label: "main_trajectory_id", type: "fk", hideInTable: true,
    fkApi: mainTrajectoriesApi, fkPk: "main_trajectory_id",
    fkLabel: (o) => `${o.main_trajectory_type ?? ""} (${String(o.main_trajectory_id).slice(0, 6)})`,
  },
  {
    key: "sub_trajectory_id", label: "sub_trajectory_id", type: "fk", hideInTable: true,
    fkApi: subTrajectoriesApi, fkPk: "sub_trajectory_id",
    fkLabel: (o) => `${o.sub_trajectory_type ?? ""} (${String(o.sub_trajectory_id).slice(0, 6)})`,
  },
  { key: "trajectory_csv_path", label: "trajectory_csv_path", type: "text" },
  { key: "remarks",             label: "remarks",             type: "text" },
];

export const MAIN_TRAJECTORY_FIELDS: FieldDef[] = [
  { key: "main_trajectory_type",       label: "main_trajectory_type", type: "text" },
  {
    key: "main_trajectory_parameter_id", label: "line_parameter_id", type: "fk", hideInTable: true,
    fkApi: lineParametersApi, fkPk: "main_trajectory_type_parameter_id",
    fkLabel: (o) => `length=${o.length_mm ?? "?"} (${String(o.main_trajectory_type_parameter_id).slice(0, 6)})`,
  },
  { key: "remarks", label: "remarks", type: "text" },
];

export const LINE_PARAMETER_FIELDS: FieldDef[] = [
  { key: "length_mm", label: "length_mm", type: "number" },
  { key: "remarks",   label: "remarks",   type: "text" },
];

export const SUB_TRAJECTORY_FIELDS: FieldDef[] = [
  { key: "sub_trajectory_type", label: "sub_trajectory_type", type: "text" },
  {
    key: "sub_trajectory_parameter_id", label: "wobbling_parameter_id", type: "fk", hideInTable: true,
    fkApi: wobblingParametersApi, fkPk: "sub_trajectory_type_parameter_id",
    fkLabel: (o) => `r=${o.wobble_radius_mm ?? "?"}mm (${String(o.sub_trajectory_type_parameter_id).slice(0, 6)})`,
  },
  { key: "remarks", label: "remarks", type: "text" },
];

export const WOBBLING_PARAMETER_FIELDS: FieldDef[] = [
  { key: "wobble_radius_mm",      label: "wobble_radius_mm",      type: "number" },
  { key: "wobble_frequency_hz",   label: "wobble_frequency_hz",   type: "number" },
  { key: "circumferential_speed", label: "circumferential_speed", type: "number" },
  { key: "remarks",               label: "remarks",               type: "text" },
];

export const MATERIAL_FIELDS: FieldDef[] = [
  { key: "material_name",              label: "material_name",              type: "text" },
  { key: "material_class",             label: "material_class",             type: "text" },
  { key: "density_kg_m3",              label: "density_kg_m3",              type: "number" },
  { key: "thermal_conductivity_w_mk",  label: "thermal_conductivity_w_mk",  type: "number" },
  { key: "reflectivity_1070nm",        label: "reflectivity_1070nm",        type: "number" },
  { key: "remarks",                    label: "remarks",                    type: "text" },
];

export const MATERIAL_STATE_FIELDS: FieldDef[] = [
  {
    key: "material_id", label: "material_id", type: "fk", hideInTable: true,
    fkApi: materialsApi, fkPk: "material_id",
    fkLabel: (o) => `${o.material_name ?? ""} (${String(o.material_id).slice(0, 6)})`,
  },
  { key: "thickness_mm",     label: "thickness_mm",     type: "number" },
  { key: "width_mm",         label: "width_mm",         type: "number" },
  { key: "length_mm",        label: "length_mm",        type: "number" },
  { key: "surface_condition",label: "surface_condition",type: "text" },
  { key: "remarks",          label: "remarks",          type: "text" },
];

export const SHIELDING_FIELDS: FieldDef[] = [
  { key: "gas_type",            label: "gas_type",            type: "text" },
  { key: "gas_purity_percent",  label: "gas_purity_percent",  type: "number" },
  { key: "gas_flow_l_min",      label: "gas_flow_l_min",      type: "number" },
  { key: "gas_pressure_kpa",    label: "gas_pressure_kpa",    type: "number" },
  { key: "nozzle_type",         label: "nozzle_type",         type: "text" },
  { key: "nozzle_diameter_mm",  label: "nozzle_diameter_mm",  type: "number" },
  { key: "nozzle_distance_mm",  label: "nozzle_distance_mm",  type: "number" },
  { key: "nozzle_angle_deg",    label: "nozzle_angle_deg",    type: "number" },
  { key: "remarks",             label: "remarks",             type: "text" },
];

export const RESULT_FIELDS: FieldDef[] = [
  { key: "oct_depth_mm",             label: "oct_depth_mm",             type: "number" },
  { key: "oct_surface_csv_path",     label: "oct_surface_csv_path",     type: "text" },
  { key: "oct_depth_csv_path",       label: "oct_depth_csv_path",       type: "text" },
  { key: "oct_result_csv_path",      label: "oct_result_csv_path",      type: "text" },
  { key: "cross_section_depth_mm",   label: "cross_section_depth_mm",   type: "number" },
  { key: "spatter_flag",             label: "spatter_flag",             type: "boolean" },
  { key: "spatter_severity",         label: "spatter_severity",         type: "number" },
  { key: "gap_opening_flag",         label: "gap_opening_flag",         type: "boolean" },
  { key: "gap_opening_mm",           label: "gap_opening_mm",           type: "number" },
  { key: "crack_flag",               label: "crack_flag",               type: "boolean" },
  { key: "crack_severity",           label: "crack_severity",           type: "number" },
  { key: "glass_contamination",      label: "glass_contamination",      type: "boolean" },
  { key: "surface_contamination",    label: "surface_contamination",    type: "boolean" },
  { key: "penetration_flag",         label: "penetration_flag",         type: "boolean" },
  { key: "dissimilar_material_flag", label: "dissimilar_material_flag", type: "boolean" },
  { key: "remarks",                  label: "remarks",                  type: "text" },
];

export const OBSERVATION_FIELDS: FieldDef[] = [
  { key: "observer_name",        label: "observer_name",        type: "text" },
  { key: "observation_datetime", label: "observation_datetime", type: "date" },
  { key: "comment",              label: "comment",              type: "text" },
  { key: "remarks",              label: "remarks",              type: "text" },
];

export const FILE_FIELDS: FieldDef[] = [
  { key: "remarks", label: "remarks", type: "text" },
];

export const PROJECT_FIELDS: FieldDef[] = [
  { key: "project_name", label: "project_name", type: "text" },
];

export const EXPERIMENT_MATERIAL_FIELDS: FieldDef[] = [
  { key: "experiment_material_id", label: "experiment_material_id", type: "text" },
  {
    key: "material_state_id", label: "material_state_id", type: "fk", hideInTable: true,
    fkApi: materialStatesApi, fkPk: "material_state_id",
    fkLabel: (o) => `t=${o.thickness_mm ?? "?"}mm (${String(o.material_state_id).slice(0, 6)})`,
  },
  { key: "material_role", label: "material_role", type: "text" },
  { key: "remarks",       label: "remarks",       type: "text" },
];
