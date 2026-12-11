import { useEffect, useState } from "react";
import { Box, Button, CircularProgress, Typography } from "@mui/material";
import RefreshIcon from "@mui/icons-material/Refresh";
import MermaidChart from "../components/MermaidChart";
import api from "../api/client";

interface Props {
  darkMode?: boolean;
}

export default function DocumentsPage({ darkMode }: Props) {
  const [liveChart, setLiveChart] = useState<string | null>(null);
  const [liveError, setLiveError] = useState(false);
  const [liveLoading, setLiveLoading] = useState(false);

  const loadLive = () => {
    setLiveLoading(true);
    setLiveError(false);
    api.get<string>("/api/docs/er_diagram_live").then(r => {
      setLiveChart(r.data);
    }).catch(() => setLiveError(true))
      .finally(() => setLiveLoading(false));
  };

  // eslint-disable-next-line react-hooks/set-state-in-effect -- intentional: fetch live ER diagram on mount
  useEffect(() => { loadLive(); }, []);

  return (
    <Box>
      <Box sx={{ display: "flex", justifyContent: "flex-end", mb: 1 }}>
        <Button size="small" variant="outlined" startIcon={<RefreshIcon />} onClick={loadLive} disabled={liveLoading}>
          Refresh
        </Button>
      </Box>
      {liveError ? (
        <Typography color="error">Failed to generate live ER diagram.</Typography>
      ) : liveLoading || liveChart === null ? (
        <Box sx={{ display: "flex", justifyContent: "center", mt: 4 }}><CircularProgress /></Box>
      ) : (
        <MermaidChart chart={liveChart} darkMode={darkMode} />
      )}
    </Box>
  );
}