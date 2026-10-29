import { useState } from "react";
import { Box, Tab, Tabs } from "@mui/material";
import ExperimentList from "../components/experiments/ExperimentList";
import AnalysisTab from "../components/experiments/AnalysisTab";
import ExpDeepEditDialog from "../components/projects/ExpDeepEditDialog";
import type { Experiment } from "../api/experiments";

const EMPTY_EXP = {
  galvano_system_id: null,
  welding_condition_id: null,
  experiment_material_id: null,
  shielding_condition_id: null,
  result_id: null,
  observation_id: null,
  file_id: null,
  project_id: null,
  remarks: null,
};

export default function ExperimentPage() {
  const [refresh, setRefresh] = useState(0);
  const [subTab, setSubTab] = useState(0);
  const [editingExperiment, setEditingExperiment] = useState<Experiment | undefined>();
  const [dialogOpen, setDialogOpen] = useState(false);

  const handleSaved = () => {
    setRefresh((r) => r + 1);
    setEditingExperiment(undefined);
    setDialogOpen(false);
    setSubTab(0);
  };

  const openEditor = (experiment?: Experiment) => {
    setEditingExperiment(experiment ? { ...experiment } : undefined);
    setDialogOpen(true);
  };

  const closeEditor = () => {
    setEditingExperiment(undefined);
    setDialogOpen(false);
    setSubTab(0);
  };

  return (
    <Box>
      <Tabs
        value={subTab}
        onChange={(_, v) => setSubTab(v)}
        sx={{ borderBottom: 1, borderColor: "divider", mb: 1, minHeight: 36 }}
        slotProps={{ indicator: { style: { height: 2 } } }}
      >
        <Tab label="Experiment List" sx={{ minHeight: 36, py: 0.5, fontSize: 13 }} />
        <Tab label="Analysis" sx={{ minHeight: 36, py: 0.5, fontSize: 13 }} />
      </Tabs>

      {subTab === 0 && (
        <ExperimentList
          onSelect={openEditor}
          onAddNew={() => openEditor()}
          refresh={refresh}
        />
      )}
      {subTab === 1 && (
        <AnalysisTab
          projectId={undefined}
          triggerBatchReport={false}
          onBatchReportDone={() => {}}
        />
      )}

      <ExpDeepEditDialog
        open={dialogOpen}
        initial={editingExperiment ?? EMPTY_EXP}
        title={editingExperiment ? "Edit Experiment" : "New Experiment"}
        saving={false}
        onClose={closeEditor}
        onSaved={handleSaved}
      />
    </Box>
  );
}
