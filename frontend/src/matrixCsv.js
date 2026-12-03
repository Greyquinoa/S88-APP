// matrixCsv.js — CSV format shared by the Mode × CM matrix and the valve
// sequence grid (Library > Mode Commands). Rows = CMs/valves, columns = modes.
//
//   sep=,
//   CM \ Mode,1. Idle,4. Fill
//   XV101,0,1
//
// "sep=," tells Excel the delimiter regardless of locale; a UTF-8 BOM makes
// Excel open the file without the import dialog.

const BOM = "﻿";

// valueOf(mode, colName) → cell value written for that CM/valve in that mode
export function buildMatrixCsv(columns, modes, valueOf) {
  const SEP = ",";
  const esc = v => {
    const s = String(v);
    return /[,"\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  // Mode headers formatted as "Nr. Name" — plain text, no colon, easy to read in Excel.
  const hdr = [esc("CM \\ Mode"), ...modes.map(m => esc(`${m.mode_nr ?? m.mode_nr}. ${m.mode_name ?? ""}`))];
  const dataRows = columns.map(colName => [esc(colName), ...modes.map(m => esc(valueOf(m, colName)))]);
  return BOM + [`sep=${SEP}`, hdr, ...dataRows].map(r => Array.isArray(r) ? r.join(SEP) : r).join("\r\n");
}

export function downloadCsv(csv, fileName) {
  const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url; a.download = fileName;
  a.click();
  URL.revokeObjectURL(url);
}

// Returns null when the file has no data rows, else
// { modes: [{ mode_nr, mode_name }], rows: [{ name, values: string[] }] }
// where values[i] is the raw cell for modes[i].
export function parseMatrixCsv(rawText) {
  // Strip BOM if present, normalise line endings
  let text = rawText.replace(/^﻿/, "");
  text = text.replace(/\r\n/g, "\n").replace(/\r/g, "\n");

  // Auto-detect separator from the first line (handles locales that save with ;)
  const firstLine = text.split("\n")[0] || "";
  const SEP = firstLine.includes(";") && !firstLine.includes(",") ? ";" : ",";

  const parseRow = line => {
    const cells = []; let cur = ""; let inQ = false;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (inQ) {
        if (ch === '"' && line[i + 1] === '"') { cur += '"'; i++; }
        else if (ch === '"') { inQ = false; }
        else cur += ch;
      } else {
        if (ch === '"') { inQ = true; }
        else if (ch === SEP) { cells.push(cur.trim()); cur = ""; }
        else cur += ch;
      }
    }
    cells.push(cur.trim());
    return cells;
  };

  let lines = text.split("\n").filter(l => l.trim());
  // Skip "sep=X" hint line if present
  if (lines.length && /^sep=/i.test(lines[0])) lines = lines.slice(1);
  if (lines.length < 2) return null;

  const headerCells = parseRow(lines[0]);
  // headerCells[0] = corner cell (ignored). Rest = mode headers "Nr. Name"
  // Accepts: "1. Auto", "1:Auto", "1 - Auto", or bare "Auto"
  const modes = headerCells.slice(1).map((h, i) => {
    const m = h.match(/^(\d+)[.\-: ]+(.*)$/);
    const nr = m ? (parseInt(m[1]) || i + 1) : i + 1;
    const name = m ? m[2].trim() : h.trim();
    return { mode_nr: nr, mode_name: name };
  });

  const rows = [];
  for (let ri = 1; ri < lines.length; ri++) {
    const cells = parseRow(lines[ri]);
    const name = cells[0] || "";
    if (!name) continue;
    rows.push({ name, values: modes.map((_, mi) => cells[mi + 1] ?? "") });
  }
  return { modes, rows };
}

export function readFileText(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = e => resolve(e.target.result);
    reader.onerror = () => reject(reader.error);
    reader.readAsText(file, "UTF-8");
  });
}
