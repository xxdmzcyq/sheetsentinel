'use strict';
// Safe, explainable fixes only. Never changes numbers, emails or ids; never guesses ambiguous dates.
// Returns the cleaned table plus a change log the agent and the comment can quote.

const { isBlank } = require('./profile');

function pad(n) { return String(n).padStart(2, '0'); }

function validYmd(y, m, d) {
  y = +y; m = +m; d = +d;
  if (m < 1 || m > 12 || d < 1 || d > 31) return null;
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCMonth() !== m - 1) return null;
  return `${y}-${pad(m)}-${pad(d)}`;
}

// -> { value, ambiguous }
function normaliseDate(raw) {
  const s = String(raw).trim();
  let m;
  if ((m = s.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/))) return { value: validYmd(m[1], m[2], m[3]) };
  if ((m = s.match(/^(\d{4})年(\d{1,2})月(\d{1,2})日$/))) return { value: validYmd(m[1], m[2], m[3]) };
  if ((m = s.match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{4})$/))) {
    const a = +m[1]; const b = +m[2];
    if (a > 12 && b <= 12) return { value: validYmd(m[3], b, a) }; // DD/MM/YYYY
    if (b > 12 && a <= 12) return { value: validYmd(m[3], a, b) }; // MM/DD/YYYY
    if (a === b) return { value: validYmd(m[3], a, b) };
    return { value: null, ambiguous: true };
  }
  return { value: null };
}

function cleanDataset(table, report, contract) {
  const { headers } = table;
  const rows = table.rows.map((r) => r.slice());
  const colRules = (contract && contract.columns) || {};
  const log = [];
  const manual = [];
  const note = (type, column, count, detail) => { if (count > 0) log.push({ type, column, count, detail }); };

  headers.forEach((name, ci) => {
    const col = report.columns.find((c) => c.name === name) || {};
    const type = colRules[name] && colRules[name].type ? colRules[name].type : col.inferredType;

    // 1. trim + collapse inner whitespace
    let trimmed = 0;
    rows.forEach((r) => { const v = r[ci]; const t = String(v).replace(/[ \t\u00A0\u3000]+/g, ' ').trim(); if (t !== v) { r[ci] = t; trimmed += 1; } });
    note('trim_whitespace', name, trimmed, 'Removed extra spaces');

    // 2. dates -> YYYY-MM-DD
    if (type === 'date') {
      let fixed = 0; const amb = [];
      rows.forEach((r, ri) => {
        if (isBlank(r[ci])) return;
        const { value, ambiguous } = normaliseDate(r[ci]);
        if (value && value !== r[ci]) { r[ci] = value; fixed += 1; } else if (ambiguous) amb.push(ri + 2);
      });
      note('standardise_dates', name, fixed, 'Converted to YYYY-MM-DD');
      if (amb.length) manual.push({ column: name, count: amb.length, rows: amb.slice(0, 5), reason: 'Day and month cannot be told apart (e.g. 03/04/2026)' });
    }

    // 3. case / spacing variants -> dominant spelling (text columns only), or to the contract's allowed spelling
    const categorical = (col.distinct || 0) <= Math.max(30, (col.nonBlank || 0) * 0.2);
    if ((type === 'string' || type === undefined) && categorical) {
      const allowed = Array.isArray(colRules[name] && colRules[name].allowed) ? colRules[name].allowed : null;
      const groups = new Map();
      rows.forEach((r) => { if (isBlank(r[ci])) return; const k = r[ci].toLowerCase(); const g = groups.get(k) || new Map(); g.set(r[ci], (g.get(r[ci]) || 0) + 1); groups.set(k, g); });
      const canon = new Map();
      for (const [k, g] of groups) {
        const fromContract = allowed && allowed.find((a) => a.toLowerCase() === k);
        const target = fromContract || (g.size > 1 ? [...g.entries()].sort((a, b) => b[1] - a[1])[0][0] : null);
        if (target) canon.set(k, target);
      }
      let unified = 0;
      rows.forEach((r) => { if (isBlank(r[ci])) return; const t = canon.get(r[ci].toLowerCase()); if (t && t !== r[ci]) { r[ci] = t; unified += 1; } });
      note('unify_spelling', name, unified, allowed ? 'Matched the allowed values in the data contract' : 'Used the most common spelling');
    }
  });

  // 4. exact duplicate rows (after the fixes above)
  const seen = new Set(); const kept = []; const dropped = [];
  rows.forEach((r, ri) => { const k = r.join('\u0001'); if (seen.has(k)) dropped.push(ri + 2); else { seen.add(k); kept.push(r); } });
  note('remove_duplicate_rows', null, dropped.length, `Removed rows ${dropped.slice(0, 8).join(', ')}${dropped.length > 8 ? ' …' : ''}`);

  // 5. everything else needs a human
  const autoRules = new Set(['mixed_date_formats', 'duplicate_rows', 'inconsistent_spelling']);
  report.findings.filter((f) => !autoRules.has(f.rule)).forEach((f) => {
    manual.push({ column: f.column, count: f.count, rows: f.sampleRows, reason: f.message });
  });

  return { table: { headers, rows: kept }, changes: log, manual, rowsBefore: table.rows.length, rowsAfter: kept.length };
}

function toCsv(table) {
  const esc = (v) => { const s = String(v ?? ''); return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
  // BOM so Excel opens UTF-8 (including Chinese) correctly
  return '﻿' + [table.headers, ...table.rows].map((r) => r.map(esc).join(',')).join('\r\n') + '\r\n';
}

function cleanedFileName(fileName) {
  const base = String(fileName).replace(/\.(csv|tsv|tab|xlsx|xlsm|xls)$/i, '');
  return `${base}.cleaned.csv`;
}

module.exports = { cleanDataset, toCsv, cleanedFileName, normaliseDate };
