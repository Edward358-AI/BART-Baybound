/**
 * Minimal RFC 4180 CSV parser for GTFS files. Hand-rolled because GTFS is
 * plain CSV (quoted fields, "" escapes, CRLF) and we want strict failures on
 * malformed input rather than a lenient guess.
 */
export function parseCsv(text: string): Record<string, string>[] {
  const rows = parseRows(text);
  const header = rows[0];
  if (!header || header.length === 0) {
    throw new Error("CSV has no header row");
  }
  const columns = header.map((h) => h.trim());
  const out: Record<string, string>[] = [];
  for (let i = 1; i < rows.length; i++) {
    const row = rows[i];
    if (!row) continue;
    if (row.length === 1 && row[0] === "") continue; // trailing blank line
    if (row.length !== columns.length) {
      throw new Error(
        `CSV row ${i + 1} has ${row.length} fields, expected ${columns.length}`,
      );
    }
    const record: Record<string, string> = {};
    for (let c = 0; c < columns.length; c++) {
      record[columns[c] as string] = row[c] as string;
    }
    out.push(record);
  }
  return out;
}

function parseRows(text: string): string[][] {
  const src = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text; // strip BOM
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let inQuotes = false;
  let i = 0;

  while (i < src.length) {
    const ch = src[i] as string;
    if (inQuotes) {
      if (ch === '"') {
        if (src[i + 1] === '"') {
          field += '"';
          i += 2;
        } else {
          inQuotes = false;
          i += 1;
        }
      } else {
        field += ch;
        i += 1;
      }
      continue;
    }
    switch (ch) {
      case '"':
        if (field.length > 0) {
          throw new Error(`Unexpected quote mid-field at offset ${i}`);
        }
        inQuotes = true;
        i += 1;
        break;
      case ",":
        row.push(field);
        field = "";
        i += 1;
        break;
      case "\r":
        i += 1; // handled by the following \n (or ignored if bare)
        break;
      case "\n":
        row.push(field);
        rows.push(row);
        row = [];
        field = "";
        i += 1;
        break;
      default:
        field += ch;
        i += 1;
    }
  }
  if (inQuotes) {
    throw new Error("CSV ended inside a quoted field");
  }
  if (field.length > 0 || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return rows;
}
