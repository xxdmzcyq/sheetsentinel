'use strict';
// Builds the Jira comment (Atlassian Document Format) for a quality report.

const text = (t, marks) => (marks ? { type: 'text', text: String(t), marks } : { type: 'text', text: String(t) });
const strong = (t) => text(t, [{ type: 'strong' }]);
const para = (...content) => ({ type: 'paragraph', content: content.filter(Boolean) });
const cell = (content, header) => ({ type: header ? 'tableHeader' : 'tableCell', content: [para(...content)] });
const row = (cells) => ({ type: 'tableRow', content: cells });

const STATUS_COLOR = { high: 'red', medium: 'yellow', low: 'neutral' };
const status = (sev) => ({ type: 'status', attrs: { text: sev.toUpperCase(), color: STATUS_COLOR[sev] || 'neutral' } });

function truncate(s, n) { s = String(s); return s.length > n ? `${s.slice(0, n - 1)}…` : s; }

function buildReportAdf({ fileName, report, summary, contractSource, contractWarning, previous }) {
  const panelType = report.score >= 90 ? 'success' : report.score >= 70 ? 'warning' : 'error';
  const sc = report.severityCounts;
  const content = [
    { type: 'heading', attrs: { level: 3 }, content: [text(`SheetSentinel report: ${fileName}`)] },
    { type: 'panel', attrs: { panelType }, content: [
      para(strong(`Quality score ${report.score}/100 (${report.verdict})`), text(` · ${report.rowCount} rows × ${report.columnCount} columns · ${sc.high} high, ${sc.medium} medium, ${sc.low} low findings`)),
    ] },
  ];
  if (previous) {
    const d = report.score - previous.score;
    content.push(para(strong('Compared with the last check: '), text(`${previous.score} → ${report.score} (${d >= 0 ? '+' : ''}${d}) since ${previous.fileName}`)));
  }
  if (summary) content.push(para(strong('Summary: '), text(truncate(summary, 1500))));
  if (contractSource && contractSource.type === 'confluence') {
    content.push(para(text('Checked against the Confluence data contract: ', [{ type: 'em' }]), text(contractSource.title || contractSource.url, [{ type: 'link', attrs: { href: contractSource.url } }])));
  } else if (contractSource) {
    content.push(para(text(`Checked against: ${contractSource.title || 'data contract in this work item'}.`, [{ type: 'em' }])));
  } else {
    content.push(para(text('Checked with automatic rules only. Link a Confluence data contract page in the description for stricter checks.', [{ type: 'em' }])));
  }
  if (contractWarning) content.push({ type: 'panel', attrs: { panelType: 'warning' }, content: [para(text(`Data contract not applied: ${truncate(contractWarning, 300)}`))] });

  if (report.findings.length) {
    const rows = [row([cell([text('Severity')], true), cell([text('Column')], true), cell([text('Issue')], true), cell([text('Rows (sample)')], true), cell([text('Suggested fix')], true)])];
    report.findings.slice(0, 12).forEach((f) => {
      rows.push(row([
        { type: 'tableCell', content: [para(status(f.severity))] },
        cell([text(f.column || 'all')]),
        cell([text(truncate(f.message, 220))]),
        cell([text(f.sampleRows.length ? f.sampleRows.join(', ') + (f.count > f.sampleRows.length ? ' …' : '') : '–')]),
        cell([text(truncate(f.fix, 160))]),
      ]));
    });
    content.push({ type: 'table', attrs: { isNumberColumnEnabled: false, layout: 'default' }, content: rows });
    if (report.findings.length > 12 || report.findingsTruncated) content.push(para(text('More findings are available in the SheetSentinel panel.', [{ type: 'em' }])));
  } else {
    content.push(para(text('No issues found. ✅')));
  }
  content.push(para(text('Numbers in this report are computed by deterministic checks, not by AI. Row numbers match the spreadsheet (header = row 1).', [{ type: 'em' }])));
  return { type: 'doc', version: 1, content };
}

const CHANGE_LABEL = {
  trim_whitespace: 'Trimmed spaces',
  standardise_dates: 'Standardised dates',
  unify_spelling: 'Unified spelling',
  remove_duplicate_rows: 'Removed duplicate rows',
};

function buildCleanAdf({ source, cleanedName, before, after, cleaned }) {
  const content = [
    { type: 'heading', attrs: { level: 3 }, content: [text(`SheetSentinel cleaned copy: ${cleanedName}`)] },
    { type: 'panel', attrs: { panelType: after.score >= 90 ? 'success' : 'info' }, content: [
      para(strong(`Score ${before.score} → ${after.score}`), text(` · rows ${cleaned.rowsBefore} → ${cleaned.rowsAfter} · original file "${source}" was not changed`)),
    ] },
  ];
  if (cleaned.changes.length) {
    const rows = [row([cell([text('Fix')], true), cell([text('Column')], true), cell([text('Cells / rows')], true), cell([text('Detail')], true)])];
    cleaned.changes.forEach((c) => rows.push(row([cell([text(CHANGE_LABEL[c.type] || c.type)]), cell([text(c.column || 'all')]), cell([text(c.count)]), cell([text(truncate(c.detail, 160))])])));
    content.push({ type: 'table', attrs: { isNumberColumnEnabled: false, layout: 'default' }, content: rows });
  } else {
    content.push(para(text('Nothing could be fixed automatically.')));
  }
  if (cleaned.manual.length) {
    content.push(para(strong('Still needs a human (not changed on purpose):')));
    content.push({ type: 'bulletList', content: cleaned.manual.slice(0, 8).map((m) => ({ type: 'listItem', content: [para(text(`${m.column || 'all'}: ${truncate(m.reason, 180)}${m.rows && m.rows.length ? ` (rows ${m.rows.join(', ')})` : ''}`))] })) });
  }
  content.push(para(text('Only safe fixes are applied: spacing, unambiguous dates, spelling variants and exact duplicates. Numbers, emails and ids are never changed.', [{ type: 'em' }])));
  return { type: 'doc', version: 1, content };
}

function plainDescription(lines) {
  return { type: 'doc', version: 1, content: lines.map((l) => para(text(l))) };
}

module.exports = { buildReportAdf, buildCleanAdf, plainDescription };
