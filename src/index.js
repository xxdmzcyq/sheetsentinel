import Resolver from '@forge/resolver';
import { kvs } from '@forge/kvs';
import { parseDataFile } from './lib/parse';
import { profileDataset } from './lib/profile';
import { contractFromDescription, confluencePageFromDescription, contractFromStorage } from './lib/contract';
import { buildReportAdf, buildCleanAdf, plainDescription } from './lib/adf';
import { cleanDataset, toCsv, cleanedFileName } from './lib/clean';
import { getIssue, dataAttachments, downloadAttachment, addComment, subtaskTypeId, createSubtask, uploadAttachment, getConfluencePage } from './lib/jira';

// ---------- shared core ----------

function issueKeyFrom(payload) {
  const fromInput = payload && typeof payload.issueKey === 'string' ? payload.issueKey.trim().toUpperCase() : '';
  const fromContext = payload && payload.context && payload.context.jira && payload.context.jira.issueKey;
  const key = fromInput || fromContext;
  if (!key) throw new Error('No work item key. Open a work item or tell me its key (for example OPS-12).');
  if (!/^[A-Z][A-Z0-9_]+-\d+$/.test(key)) throw new Error(`"${key}" does not look like a Jira work item key.`);
  return key;
}

// Confluence page linked in the description wins; a JSON block in the description is the fallback.
async function resolveContract(description) {
  const page = confluencePageFromDescription(description);
  let contractWarning = null;
  if (page) {
    try {
      const p = await getConfluencePage(page.pageId);
      const c = contractFromStorage(p.html, p.title);
      if (c) return { contract: c, contractSource: { type: 'confluence', title: p.title, url: page.url } };
      contractWarning = `The linked Confluence page "${p.title}" has no contract table (needs a "Column" header) or JSON block.`;
    } catch (e) {
      contractWarning = e.message;
    }
  }
  const c = contractFromDescription(description);
  return { contract: c, contractSource: c ? { type: 'description', title: c.name } : null, contractWarning };
}

async function runCheck(issueKey, attachmentId) {
  const issue = await getIssue(issueKey);
  const files = dataAttachments(issue);
  if (files.length === 0) throw new Error(`Work item ${issueKey} has no CSV, TSV or Excel attachments.`);
  const file = attachmentId ? files.find((f) => f.id === String(attachmentId).trim()) : files[0];
  if (!file) throw new Error(`Attachment ${attachmentId} is not a data file on ${issueKey}. Available: ${files.map((f) => `${f.id} (${f.fileName})`).join(', ')}`);
  if (file.tooLarge) throw new Error(`${file.fileName} is larger than 4 MB. Split it or attach a sample.`);

  const buf = await downloadAttachment(file.id);
  const table = parseDataFile(buf, file.fileName);
  const { contract, contractSource, contractWarning } = await resolveContract(issue.fields.description);
  const report = profileDataset(table, contract);
  return { issue, file, table, contract, contractSource, contractWarning, report };
}

async function saveReport(issueKey, file, report, summary, contractSource) {
  const record = {
    attachmentId: file.id, fileName: file.fileName, checkedAt: new Date().toISOString(),
    score: report.score, verdict: report.verdict, rowCount: report.rowCount, columnCount: report.columnCount,
    severityCounts: report.severityCounts, contractUsed: report.contractUsed, contractSource: contractSource || null, summary: summary || null,
    findings: report.findings.map(({ severity, column, message, sampleRows, count, fix }) => ({ severity, column, message, sampleRows, count, fix })),
  };
  await kvs.set(`report:${issueKey}`, record);
  return record;
}

function logCall(action, payload) {
  const ctx = payload && payload.context;
  const issueKey = (payload && payload.issueKey) || (ctx && ctx.jira && ctx.jira.issueKey) || '-';
  console.log(JSON.stringify({ app: 'SheetSentinel', action, issueKey, module: ctx && ctx.moduleKey }));
}

function errorResult(e) {
  console.error(e);
  return { ok: false, error: e.message || String(e) };
}

// ---------- Rovo actions (also exposed as MCP tools) ----------

export async function listDataAttachments(payload) {
  try {
    logCall('list-data-attachments', payload);
    const issueKey = issueKeyFrom(payload);
    const issue = await getIssue(issueKey);
    const files = dataAttachments(issue);
    return { ok: true, issueKey, summary: issue.fields.summary, dataFiles: files, note: files.length ? 'Newest first.' : 'No CSV/TSV/Excel attachments on this work item.' };
  } catch (e) { return errorResult(e); }
}

export async function profileDataAttachment(payload) {
  try {
    logCall('profile-data-attachment', payload);
    const issueKey = issueKeyFrom(payload);
    const { file, table, contract, contractSource, contractWarning, report } = await runCheck(issueKey, payload.attachmentId);
    await saveReport(issueKey, file, report, null, contractSource);
    return {
      ok: true, issueKey, attachmentId: file.id, fileName: file.fileName,
      sheet: table.meta.sheetName, encoding: table.meta.encoding, truncatedRows: !!table.truncated,
      contract: contract ? contract.name : null,
      contractSource, contractWarning,
      ...report,
      instructions: 'Quote only the numbers above. Row numbers match the spreadsheet (header = row 1).',
    };
  } catch (e) { return errorResult(e); }
}

export async function postQualityReport(payload) {
  try {
    logCall('post-quality-report', payload);
    const issueKey = issueKeyFrom(payload);
    const { file, contract, contractSource, contractWarning, report } = await runCheck(issueKey, payload.attachmentId);
    const summary = typeof payload.summary === 'string' ? payload.summary.trim() : '';
    const previous = await kvs.get(`report:${issueKey}`);
    const prev = previous && previous.attachmentId !== file.id ? { fileName: previous.fileName, score: previous.score } : null;
    await addComment(issueKey, buildReportAdf({ fileName: file.fileName, report, summary, contractSource, contractWarning, previous: prev }));
    await saveReport(issueKey, file, report, summary, contractSource);
    return { ok: true, issueKey, posted: true, score: report.score, verdict: report.verdict, severityCounts: report.severityCounts, previousScore: prev ? prev.score : null };
  } catch (e) { return errorResult(e); }
}

export async function createFixTasks(payload) {
  try {
    logCall('create-fix-tasks', payload);
    const issueKey = issueKeyFrom(payload);
    const max = Math.min(10, Math.max(1, parseInt(payload.maxTasks, 10) || 5));
    const { issue, file, report } = await runCheck(issueKey, payload.attachmentId);
    const todo = report.findings.filter((f) => f.severity !== 'low');
    if (!todo.length) return { ok: true, issueKey, created: [], note: 'No high or medium findings, nothing to create.' };

    const projectKey = issue.fields.project.key;
    const typeId = await subtaskTypeId(projectKey);
    if (!typeId) return { ok: false, error: `Project ${projectKey} has no sub-task issue type, so I cannot create fix tasks.` };

    const doneKey = `tasks:${issueKey}:${file.id}`;
    const done = (await kvs.get(doneKey)) || {};
    const created = []; const skipped = [];
    for (const f of todo) {
      if (created.length >= max) break;
      if (done[f.id]) { skipped.push({ finding: f.id, existing: done[f.id] }); continue; }
      const summary = `[Data fix] ${f.column ? `${f.column}: ` : ''}${f.message}`.slice(0, 250);
      const desc = plainDescription([
        `File: ${file.fileName} (attachment ${file.id})`,
        `Severity: ${f.severity.toUpperCase()} · affected rows: ${f.count}`,
        `Sample rows: ${f.sampleRows.join(', ') || '–'}`,
        f.sampleValues.length ? `Sample values: ${f.sampleValues.join(' | ')}` : null,
        `Suggested fix: ${f.fix}`,
        'Created by SheetSentinel from a deterministic data check.',
      ].filter(Boolean));
      const res = await createSubtask({ projectKey, parentKey: issueKey, typeId, summary, description: desc });
      done[f.id] = res.key;
      created.push({ key: res.key, finding: f.id, severity: f.severity });
    }
    await kvs.set(doneKey, done);
    return { ok: true, issueKey, created, skipped };
  } catch (e) { return errorResult(e); }
}

async function makeCleanCopy(issueKey, attachmentId) {
  const { file, table, contract, contractSource, report } = await runCheck(issueKey, attachmentId);
  if (/\.cleaned\.csv$/i.test(file.fileName)) throw new Error(`${file.fileName} is already a cleaned copy.`);
  const cleaned = cleanDataset(table, report, contract);
  const after = profileDataset(cleaned.table, contract);
  const name = cleanedFileName(file.fileName);
  const uploaded = await uploadAttachment(issueKey, name, toCsv(cleaned.table));
  await addComment(issueKey, buildCleanAdf({ source: file.fileName, cleanedName: name, before: report, after, cleaned }));
  const saved = await saveReport(issueKey, { id: String(uploaded && uploaded.id), fileName: name }, after, null, contractSource);
  return {
    ok: true, issueKey, cleanedFile: name, cleanedAttachmentId: uploaded && String(uploaded.id),
    scoreBefore: report.score, scoreAfter: after.score, rowsBefore: cleaned.rowsBefore, rowsAfter: cleaned.rowsAfter,
    changes: cleaned.changes, needsHuman: cleaned.manual.slice(0, 10), report: saved,
    note: 'The original attachment was not changed. Quote only these numbers.',
  };
}

export async function createCleanedCopy(payload) {
  try {
    logCall('create-cleaned-copy', payload);
    const { report, ...rest } = await makeCleanCopy(issueKeyFrom(payload), payload.attachmentId);
    return rest;
  } catch (e) { return errorResult(e); }
}

// ---------- Issue panel resolver ----------

const panelResolver = new Resolver();

panelResolver.define('getReport', async ({ context }) => {
  const issueKey = context.extension.issue.key;
  return { issueKey, report: (await kvs.get(`report:${issueKey}`)) || null };
});

panelResolver.define('runCheck', async ({ context }) => {
  const issueKey = context.extension.issue.key;
  try {
    const { file, report, contractSource, contractWarning } = await runCheck(issueKey);
    return { issueKey, contractWarning, report: await saveReport(issueKey, file, report, null, contractSource) };
  } catch (e) { return { issueKey, error: e.message }; }
});

panelResolver.define('cleanCopy', async ({ context }) => {
  const issueKey = context.extension.issue.key;
  try {
    const r = await makeCleanCopy(issueKey);
    return { issueKey, report: r.report, cleaned: { name: r.cleanedFile, before: r.scoreBefore, after: r.scoreAfter } };
  } catch (e) { return { issueKey, error: e.message }; }
});

export const resolver = panelResolver.getDefinitions();
