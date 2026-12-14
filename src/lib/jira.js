// Jira REST helpers. Reads run as the user (respects their permissions); writes run as the app,
// so comments and sub-tasks are clearly authored by SheetSentinel.
import api, { route } from '@forge/api';
import FormData from 'form-data';
import { fileKind } from './parse';

const MAX_BYTES = 4 * 1024 * 1024; // stay well under the 5 MB action payload limit

async function json(res, what) {
  if (!res.ok) {
    const body = await res.text().catch(() => '');
    throw new Error(`${what} failed (${res.status}): ${body.slice(0, 200)}`);
  }
  return res.status === 204 ? null : res.json();
}

export async function getIssue(issueKey) {
  const res = await api.asUser().requestJira(route`/rest/api/3/issue/${issueKey}?fields=summary,description,attachment,project,issuetype`);
  return json(res, `Reading work item ${issueKey}`);
}

export function dataAttachments(issue) {
  return (issue.fields.attachment || [])
    .filter((a) => fileKind(a.filename))
    .sort((a, b) => new Date(b.created) - new Date(a.created))
    .map((a) => ({ id: String(a.id), fileName: a.filename, sizeBytes: a.size, created: a.created, author: a.author && a.author.displayName, tooLarge: a.size > MAX_BYTES }));
}

export async function downloadAttachment(id) {
  const res = await api.asUser().requestJira(route`/rest/api/3/attachment/content/${id}?redirect=false`);
  if (!res.ok) throw new Error(`Downloading attachment ${id} failed (${res.status})`);
  return Buffer.from(await res.arrayBuffer());
}

export async function addComment(issueKey, adfBody) {
  const res = await api.asApp().requestJira(route`/rest/api/3/issue/${issueKey}/comment`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ body: adfBody }),
  });
  return json(res, 'Posting the report comment');
}

export async function subtaskTypeId(projectKey) {
  const res = await api.asApp().requestJira(route`/rest/api/3/issue/createmeta/${projectKey}/issuetypes`);
  const data = await json(res, 'Reading issue types');
  const list = data.issueTypes || data.values || [];
  const st = list.find((t) => t.subtask);
  return st ? st.id : null;
}

export async function createSubtask({ projectKey, parentKey, typeId, summary, description }) {
  const res = await api.asApp().requestJira(route`/rest/api/3/issue`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ fields: { project: { key: projectKey }, parent: { key: parentKey }, issuetype: { id: typeId }, summary, description, labels: ['sheetsentinel'] } }),
  });
  return json(res, 'Creating a fix task');
}

// Upload a new attachment. Forge's fetch wants a Buffer body, so we serialise the multipart form ourselves.
export async function uploadAttachment(issueKey, fileName, content, contentType = 'text/csv') {
  const form = new FormData();
  form.append('file', Buffer.from(content, 'utf8'), { filename: fileName, contentType });
  const res = await api.asApp().requestJira(route`/rest/api/3/issue/${issueKey}/attachments`, {
    method: 'POST',
    headers: { ...form.getHeaders(), Accept: 'application/json', 'X-Atlassian-Token': 'no-check' },
    body: form.getBuffer(),
  });
  const data = await json(res, 'Uploading the cleaned file');
  return Array.isArray(data) ? data[0] : data;
}

// Confluence page (storage format) for a data contract. Read as the user, so page permissions apply.
export async function getConfluencePage(pageId) {
  const res = await api.asUser().requestConfluence(route`/wiki/api/v2/pages/${pageId}?body-format=storage`);
  if (res.status === 404) throw new Error(`Confluence page ${pageId} was not found or you cannot view it.`);
  if (res.status === 401 || res.status === 403) throw new Error('SheetSentinel cannot read Confluence yet. Install the app on Confluence too (same site).');
  const data = await json(res, `Reading Confluence page ${pageId}`);
  return { title: data.title, html: data.body && data.body.storage ? data.body.storage.value : '', webui: data._links && data._links.webui };
}
