// Dev-only harness: renders the real SequenceView with mock IEMT_SEQ data so the
// view can be exercised by Playwright without logging in. Parallel steps are
// off, so modes 2 and 3 carry a duplicate-step error and mode 4 a gap warning.
import { StrictMode, useState } from "react";
import { createRoot } from "react-dom/client";
import "@tabler/icons-webfont/dist/tabler-icons.min.css";
import "../src/App.css";
import SequenceView from "../src/SequenceView.jsx";

const columns = ["XV-101", "XV-102", "XV-103", "XV-104"];
const initial = [
  { mode_nr: 1, mode_name: "Fill",  steps: { "XV-101": 1, "XV-102": 3, "XV-103": 2 } },
  { mode_nr: 2, mode_name: "Drain", steps: { "XV-101": 1, "XV-102": 2, "XV-103": 2 } },
  { mode_nr: 3, mode_name: "",      steps: { "XV-101": 1, "XV-102": 1, "XV-103": 2 } },
  { mode_nr: 4, mode_name: "Rinse", steps: { "XV-101": 1, "XV-102": 2, "XV-103": 4 } },
];

function App() {
  const [modes, setModes] = useState<any[]>(initial);
  (window as any).__setModes = setModes;
  return (
    <>
      <div id="outside" tabIndex={0}>outside</div>
      <SequenceView columns={columns} modes={modes} allowParallel={false} gapsAreErrors={false} limits={{}} />
    </>
  );
}
createRoot(document.getElementById("root")!).render(<StrictMode><App /></StrictMode>);
