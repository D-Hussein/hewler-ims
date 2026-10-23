// Minimal RFC 4180 CSV parser (no dependency): quoted fields, "" escapes, commas and
// newlines inside quotes, CRLF/LF line endings, optional UTF-8 BOM (Excel adds one).
// Returns an array of rows (arrays of strings). Throws Error with an Arabic message on
// malformed input (e.g. an unterminated quote) or when maxRows is exceeded.
function parseCsv(text, { maxRows = 5000 } = {}) {
  if (typeof text !== "string") throw new Error("محتوى الملف غير صالح");
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  const rows = [];
  let row = [];
  let field = "";
  let inQuotes = false;
  let quotedLine = 0;
  let line = 1;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') { field += '"'; i++; } else inQuotes = false;
      } else {
        if (ch === "\n") line++;
        field += ch;
      }
      continue;
    }
    if (ch === '"' && field === "") { inQuotes = true; quotedLine = line; continue; }
    if (ch === ",") { row.push(field); field = ""; continue; }
    if (ch === "\r") continue;
    if (ch === "\n") {
      row.push(field); rows.push(row); row = []; field = ""; line++;
      if (rows.length > maxRows) throw new Error(`عدد الأسطر يتجاوز الحد المسموح (${maxRows})`);
      continue;
    }
    field += ch;
  }
  if (inQuotes) throw new Error(`علامة اقتباس غير مغلقة تبدأ في السطر ${quotedLine}`);
  if (field !== "" || row.length) { row.push(field); rows.push(row); }
  // Drop completely empty lines (common at the end of exported files).
  return rows.filter((r) => r.some((c) => c.trim() !== ""));
}

module.exports = { parseCsv };
