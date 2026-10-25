// Pure TSV (Excel-compatible) serialisation/parsing for grid clipboard support.

/** Quote a cell the way Excel does: only when it holds a tab, newline or quote. */
function encodeCell(text: string): string {
  return /[\t\r\n"]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

export function toTsv(rows: string[][]): string {
  return rows.map((r) => r.map(encodeCell).join("\t")).join("\n");
}

/** Parse clipboard text into a rectangular-ish grid of strings. Handles
 *  quoted cells (embedded tabs/newlines/escaped quotes) and CRLF. A single
 *  trailing newline (added by Excel/Sheets) does not create an extra row. */
export function parseTsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let inQuotes = false;
  let i = 0;
  const n = text.length;

  const endCell = () => { row.push(cell); cell = ""; };
  const endRow = () => { endCell(); rows.push(row); row = []; };

  while (i < n) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') { cell += '"'; i += 2; continue; }
        inQuotes = false; i++; continue;
      }
      cell += ch; i++; continue;
    }
    if (ch === '"' && cell === "") { inQuotes = true; i++; continue; }
    if (ch === "\t") { endCell(); i++; continue; }
    if (ch === "\r") { endRow(); i += text[i + 1] === "\n" ? 2 : 1; continue; }
    if (ch === "\n") { endRow(); i++; continue; }
    cell += ch; i++;
  }
  // Flush the last row unless the text ended exactly on a row terminator.
  if (cell !== "" || row.length > 0 || inQuotes) endRow();
  return rows;
}

/** Build a lookup from display text / raw value to raw value, for columns that
 *  store ids but display labels (Type, Controller, Hierarchy). Matching is
 *  case-insensitive and trims whitespace. First entry wins on duplicate labels. */
export function buildValueLookup(
  rawValues: string[],
  format: (raw: string) => string
): (text: string) => string | undefined {
  const map = new Map<string, string>();
  const put = (k: string, raw: string) => {
    const key = k.trim().toLowerCase();
    if (!map.has(key)) map.set(key, raw);
  };
  for (const raw of rawValues) put(String(raw), raw);
  for (const raw of rawValues) put(format(raw), raw);
  return (text) => map.get(text.trim().toLowerCase());
}
