'use strict';
// Deterministic data quality engine. Input: { headers, rows } + optional contract. Output: JSON report.
// Every number the agent says comes from here.

const MAX_FINDINGS = 25;
const MAX_SAMPLE_ROWS = 5;
const PENALTY = { high: 12, medium: 6, low: 2 };

const RE = {
  integer: /^[+-]?\d{1,15}$/,
  number: /^[+-]?(\d{1,3}(,\d{3})+|\d+)?(\.\d+)?$/,
  email: /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/,
  boolean: /^(true|false|yes|no|y|n)$/i,
};

// date patterns -> label
const DATE_PATTERNS = [
  [/^\d{4}-\d{1,2}-\d{1,2}$/, 'YYYY-MM-DD'],
  [/^\d{4}\/\d{1,2}\/\d{1,2}$/, 'YYYY/MM/DD'],
  [/^\d{4}\.\d{1,2}\.\d{1,2}$/, 'YYYY.MM.DD'],
  [/^\d{4}年\d{1,2}月\d{1,2}日$/, 'YYYY年MM月DD日'],
  [/^\d{1,2}\/\d{1,2}\/\d{4}$/, 'DD/MM/YYYY or MM/DD/YYYY'],
  [/^\d{1,2}-\d{1,2}-\d{4}$/, 'DD-MM-YYYY'],
  [/^\d{1,2}\/\d{1,2}\/\d{2}$/, 'M/D/YY'],
  [/^\d{4}-\d{1,2}-\d{1,2}[ T]\d{1,2}:\d{2}(:\d{2})?(\.\d+)?Z?$/, 'YYYY-MM-DD hh:mm'],
  [/^\d{4}\/\d{1,2}\/\d{1,2} \d{1,2}:\d{2}(:\d{2})?$/, 'YYYY/MM/DD hh:mm'],
];

function isBlank(v) {
  const s = String(v ?? '').trim();
  return s === '' || /^(null|n\/a|na|none|nan|-|—)$/i.test(s);
}

function toNumber(v) {
  const s = String(v).trim().replace(/,/g, '');
  if (s === '' || !/^[+-]?(\d+)?(\.\d+)?$/.test(s)) return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

function datePattern(v) {
  const s = String(v).trim();
  for (const [re, label] of DATE_PATTERNS) if (re.test(s)) return label;
  return null;
}

function classify(v) {
  const s = String(v).trim();
  if (RE.integer.test(s)) return 'integer';
  if (RE.number.test(s) && /\d/.test(s)) return 'number';
  if (datePattern(s)) return 'date';
  if (RE.email.test(s)) return 'email';
  if (RE.boolean.test(s)) return 'boolean';
  return 'string';
}

function matchesType(value, type) {
  const c = classify(value);
  switch (type) {
    case 'integer': return c === 'integer';
    case 'number': return c === 'integer' || c === 'number';
    case 'date': return c === 'date';
    case 'email': return c === 'email';
    case 'boolean': return c === 'boolean' || /^[01]$/.test(String(value).trim());
    case 'string': return true;
    default: return true;
  }
}

function inferType(values) {
  if (values.length === 0) return 'empty';
  const counts = {};
  for (const v of values) { const c = classify(v); counts[c] = (counts[c] || 0) + 1; }
  const numeric = (counts.integer || 0) + (counts.number || 0);
  const n = values.length;
  if ((counts.integer || 0) / n >= 0.6) return 'integer';
  if (numeric / n >= 0.6) return 'number';
  for (const t of ['date', 'email', 'boolean']) if ((counts[t] || 0) / n >= 0.6) return t;
  return 'string';
}

function quantile(sorted, q) {
  const pos = (sorted.length - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo);
}

function round(n, d = 2) { return Math.round(n * 10 ** d) / 10 ** d; }

function rowNo(i) { return i + 2; } // +1 for header, +1 for 1-based (matches Excel row numbers)

class Findings {
  constructor() { this.list = []; }
  add(f) {
    const rows = f.rows || [];
    this.list.push({
      id: `${f.rule}:${f.column || '*'}`,
      severity: f.severity,
      rule: f.rule,
      column: f.column || null,
      count: f.count,
      sampleRows: rows.slice(0, MAX_SAMPLE_ROWS),
      sampleValues: (f.values || []).slice(0, MAX_SAMPLE_ROWS),
      message: f.message,
      fix: f.fix,
    });
  }
}

function profileDataset(table, contract) {
  const { headers, rows } = table;
  const c = contract && typeof contract === 'object' ? contract : null;
  const colRules = (c && c.columns) || {};
  const F = new Findings();
  const columns = [];

  // 1. required columns from contract
  for (const [name, rule] of Object.entries(colRules)) {
    if (rule && rule.required && !headers.includes(name)) {
      F.add({ severity: 'high', rule: 'missing_column', column: name, count: 1,
        message: `Required column "${name}" is missing from the file.`,
        fix: `Add a "${name}" column or rename the matching column to exactly "${name}".` });
    }
  }

  // 2. per-column checks
  headers.forEach((name, ci) => {
    const rule = colRules[name] || {};
    const vals = [];
    const blanks = [];
    rows.forEach((r, ri) => { if (isBlank(r[ci])) blanks.push(ri); else vals.push({ v: String(r[ci]), ri }); });
    const inferred = inferType(vals.map((x) => x.v));
    const type = rule.type || (inferred === 'empty' ? 'string' : inferred);
    const distinct = new Set(vals.map((x) => x.v.trim())).size;
    const col = { name, inferredType: inferred, expectedType: rule.type || null, nonBlank: vals.length, blanks: blanks.length,
      blankPct: rows.length ? round((blanks.length / rows.length) * 100, 1) : 0, distinct };

    if (vals.length === 0 && rows.length > 0) {
      F.add({ severity: rule.required ? 'high' : 'low', rule: 'empty_column', column: name, count: rows.length,
        message: `Column "${name}" is completely empty.`, fix: 'Fill the column or remove it from the export.' });
      columns.push(col);
      return;
    }

    // blanks
    if (blanks.length > 0) {
      const pct = blanks.length / rows.length;
      const severity = rule.required ? 'high' : pct > 0.2 ? 'medium' : 'low';
      F.add({ severity, rule: 'missing_values', column: name, count: blanks.length, rows: blanks.map(rowNo),
        message: `${blanks.length} of ${rows.length} rows (${round(pct * 100, 1)}%) have no "${name}".`,
        fix: rule.required ? `"${name}" is required by the data contract: fill these rows or remove them.` : `Check whether "${name}" can be filled from the source system.` });
    }

    // type mismatches
    if (type !== 'string') {
      const bad = vals.filter((x) => !matchesType(x.v, type));
      if (bad.length > 0) {
        F.add({ severity: rule.type ? 'high' : 'medium', rule: 'type_mismatch', column: name, count: bad.length,
          rows: bad.map((x) => rowNo(x.ri)), values: bad.map((x) => x.v),
          message: `${bad.length} value(s) in "${name}" are not ${type === 'integer' ? 'whole numbers' : type}.`,
          fix: `Correct or remove the non-${type} values so totals and filters work.` });
      }
    }

    // numeric stats, range and outliers
    if (type === 'integer' || type === 'number') {
      const nums = vals.map((x) => ({ n: toNumber(x.v), ri: x.ri, v: x.v })).filter((x) => x.n !== null);
      if (nums.length) {
        const sorted = nums.map((x) => x.n).sort((a, b) => a - b);
        const sum = sorted.reduce((a, b) => a + b, 0);
        Object.assign(col, { min: sorted[0], max: sorted[sorted.length - 1], mean: round(sum / sorted.length), median: round(quantile(sorted, 0.5)) });
        const hasRange = rule.min !== undefined || rule.max !== undefined;
        if (hasRange) {
          const out = nums.filter((x) => (rule.min !== undefined && x.n < rule.min) || (rule.max !== undefined && x.n > rule.max));
          if (out.length) {
            F.add({ severity: 'high', rule: 'out_of_range', column: name, count: out.length, rows: out.map((x) => rowNo(x.ri)), values: out.map((x) => x.v),
              message: `${out.length} value(s) in "${name}" are outside the allowed range ${rule.min ?? '-∞'} to ${rule.max ?? '∞'}.`,
              fix: 'Check these rows at the source; they are usually typos, refunds booked as negatives or unit mix-ups.' });
          }
        } else if (sorted.length >= 8) {
          const q1 = quantile(sorted, 0.25); const q3 = quantile(sorted, 0.75); const iqr = q3 - q1;
          if (iqr > 0) {
            const lo = q1 - 3 * iqr; const hi = q3 + 3 * iqr;
            const out = nums.filter((x) => x.n < lo || x.n > hi);
            if (out.length) {
              F.add({ severity: 'low', rule: 'outlier', column: name, count: out.length, rows: out.map((x) => rowNo(x.ri)), values: out.map((x) => x.v),
                message: `${out.length} extreme value(s) in "${name}" (far outside the typical ${round(q1)} to ${round(q3)}).`,
                fix: 'Confirm these values are real before they distort averages and totals.' });
            }
          }
        }
      }
    }

    // date formats
    if (type === 'date') {
      const byPattern = {};
      vals.forEach((x) => { const p = datePattern(x.v); if (p) (byPattern[p] = byPattern[p] || []).push(x); });
      const patterns = Object.keys(byPattern);
      col.dateFormats = patterns;
      if (patterns.length > 1) {
        const main = patterns.sort((a, b) => byPattern[b].length - byPattern[a].length)[0];
        const minority = patterns.filter((p) => p !== main).flatMap((p) => byPattern[p]);
        F.add({ severity: 'medium', rule: 'mixed_date_formats', column: name, count: minority.length, rows: minority.map((x) => rowNo(x.ri)), values: minority.map((x) => x.v),
          message: `"${name}" mixes ${patterns.length} date formats (${patterns.join(', ')}); most rows use ${main}.`,
          fix: `Convert all dates to one format, ideally YYYY-MM-DD, so sorting and monthly reports are correct.` });
      }
    }

    // allowed values
    if (Array.isArray(rule.allowed) && rule.allowed.length) {
      const allowed = new Set(rule.allowed.map((a) => String(a)));
      const bad = vals.filter((x) => !allowed.has(x.v.trim()));
      if (bad.length) {
        F.add({ severity: 'medium', rule: 'not_allowed', column: name, count: bad.length, rows: bad.map((x) => rowNo(x.ri)), values: bad.map((x) => x.v),
          message: `${bad.length} value(s) in "${name}" are not in the allowed list (${rule.allowed.slice(0, 6).join(', ')}${rule.allowed.length > 6 ? ', …' : ''}).`,
          fix: 'Map these values to an allowed value or update the data contract if the list changed.' });
      }
    }

    // pattern
    if (rule.pattern) {
      let re = null;
      try { re = new RegExp(rule.pattern); } catch (e) { re = null; }
      if (re) {
        const bad = vals.filter((x) => !re.test(x.v.trim()));
        if (bad.length) {
          F.add({ severity: 'medium', rule: 'pattern_mismatch', column: name, count: bad.length, rows: bad.map((x) => rowNo(x.ri)), values: bad.map((x) => x.v),
            message: `${bad.length} value(s) in "${name}" do not match the expected pattern.`, fix: 'Correct the format of these values.' });
        }
      }
    }

    // unique
    if (rule.unique) {
      const seen = new Map(); const dups = [];
      vals.forEach((x) => { const k = x.v.trim(); if (seen.has(k)) dups.push(x); else seen.set(k, x.ri); });
      if (dups.length) {
        F.add({ severity: 'high', rule: 'duplicate_key', column: name, count: dups.length, rows: dups.map((x) => rowNo(x.ri)), values: dups.map((x) => x.v),
          message: `${dups.length} repeated value(s) in "${name}", which must be unique.`, fix: 'Remove duplicate records or fix the id so each row is unique.' });
      }
    }

    // inconsistent spelling / casing / whitespace in categorical text
    if (type === 'string' && distinct <= Math.max(30, vals.length * 0.2)) {
      const groups = new Map();
      vals.forEach((x) => { const k = x.v.trim().toLowerCase().replace(/\s+/g, ' '); if (!groups.has(k)) groups.set(k, new Map()); const g = groups.get(k); g.set(x.v, (g.get(x.v) || []).concat(x.ri)); });
      const variants = [];
      for (const g of groups.values()) {
        if (g.size > 1) {
          const sortedVariants = [...g.entries()].sort((a, b) => b[1].length - a[1].length);
          sortedVariants.slice(1).forEach(([v, ris]) => ris.forEach((ri) => variants.push({ v, ri, main: sortedVariants[0][0] })));
        }
      }
      if (variants.length) {
        F.add({ severity: 'low', rule: 'inconsistent_spelling', column: name, count: variants.length, rows: variants.map((x) => rowNo(x.ri)), values: variants.map((x) => `${JSON.stringify(x.v)} → ${JSON.stringify(x.main)}`),
          message: `${variants.length} value(s) in "${name}" differ only by case or spaces (they will be counted as separate groups).`,
          fix: 'Standardise the spelling so pivot tables group them together.' });
      }
    }
    columns.push(col);
  });

  // 3. primary key (composite) from contract
  const pk = c && Array.isArray(c.primaryKey) ? c.primaryKey.filter((k) => headers.includes(k)) : [];
  if (pk.length && !(pk.length === 1 && colRules[pk[0]] && colRules[pk[0]].unique)) {
    const idx = pk.map((k) => headers.indexOf(k));
    const seen = new Set(); const dups = [];
    rows.forEach((r, ri) => { const k = idx.map((i) => String(r[i]).trim()).join('\u0001'); if (seen.has(k)) dups.push(ri); else seen.add(k); });
    if (dups.length) {
      F.add({ severity: 'high', rule: 'duplicate_key', column: pk.join('+'), count: dups.length, rows: dups.map(rowNo),
        message: `${dups.length} row(s) repeat the primary key (${pk.join(' + ')}).`, fix: 'Remove or merge the duplicate records.' });
    }
  }

  // 4. fully duplicated rows
  const seenRows = new Map(); const dupRows = [];
  rows.forEach((r, ri) => { const k = r.map((v) => String(v).trim()).join('\u0001'); if (seenRows.has(k)) dupRows.push(ri); else seenRows.set(k, ri); });
  if (dupRows.length) {
    F.add({ severity: 'medium', rule: 'duplicate_rows', column: null, count: dupRows.length, rows: dupRows.map(rowNo),
      message: `${dupRows.length} row(s) are exact copies of an earlier row.`, fix: 'Delete the copies; they double-count totals.' });
  }

  // 5. score + sort
  const order = { high: 0, medium: 1, low: 2 };
  const all = F.list.sort((a, b) => order[a.severity] - order[b.severity] || b.count - a.count);
  const counts = { high: 0, medium: 0, low: 0 };
  all.forEach((f) => { counts[f.severity] += 1; });
  // Penalty per finding scales with impact: 1/3 of the base at minimum, full base when it hits >= 10% of rows
  // (a missing column always counts as full impact).
  const impact = (f) => (f.rule === 'missing_column' ? 1 : Math.min(1, f.count / Math.max(1, rows.length * 0.1)));
  const penalty = all.reduce((s, f) => s + PENALTY[f.severity] * (1 / 3 + (2 / 3) * impact(f)), 0);
  const score = rows.length === 0 ? 0 : Math.max(0, Math.round(100 - penalty));
  const verdict = counts.high > 0 || score < 70 ? 'not ready' : score >= 90 ? 'ready' : 'usable with fixes';

  return {
    rowCount: rows.length,
    columnCount: headers.length,
    score,
    verdict,
    severityCounts: counts,
    contractUsed: !!c,
    findings: all.slice(0, MAX_FINDINGS),
    findingsTruncated: all.length > MAX_FINDINGS,
    columns,
  };
}

module.exports = { profileDataset, classify, inferType, isBlank };
