// Dev-only harness: renders the real InstancesGrid with mock data so the
// grid-parity features can be exercised by Playwright without logging in.
import { StrictMode, useState } from "react";
import { createRoot } from "react-dom/client";
import "@tabler/icons-webfont/dist/tabler-icons.min.css";
import InstancesGrid from "../src/InstancesGrid.tsx";
import type { InstanceRow } from "../src/InstancesGrid.tsx";

const profiles = [
  { id: "p1", cmType: "CM_VALVE", libType: "ControlModule" as const },
  { id: "p2", cmType: "CM_TRANS", libType: "ControlModule" as const },
];
const controllers = [
  { id: "7", name: "AS101", userProject: "ProjA" },
  { id: "9", name: "AS102", userProject: "ProjB" },
];
const folders = [{ id: "1", label: "PC101 / U101 / CM" }, { id: "2", label: "PC101 / U102 / CM" }];

const initial: InstanceRow[] = Array.from({ length: 30 }, (_, i) => ({
  id: String(i + 1),
  profileId: i % 2 ? "p2" : "p1",
  instanceName: `INST_${String(i + 1).padStart(3, "0")}`,
  samplingTime: String(1000 + i * 100),
  userProject: "",
  hwControllerId: i % 3 === 0 ? "7" : "",
  folderId: "1",
}));

function Harness() {
  const [rows, setRows] = useState(initial);
  (window as any).__rows = rows;
  return (
    <InstancesGrid
      libType="ControlModule"
      rowData={rows}
      cmtProfiles={profiles}
      hwControllers={controllers}
      folderOptions={folders}
      onRowUpdate={(id, field, value) =>
        setRows((prev) => prev.map((r) => (r.id === id ? { ...r, [field]: value } : r)))}
      onRowDelete={(id) => setRows((p) => p.filter((r) => r.id !== id))}
      onRowAdd={() => {}}
    />
  );
}
createRoot(document.getElementById("root")!).render(<StrictMode><Harness /></StrictMode>);
