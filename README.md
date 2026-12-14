# SheetSentinel

**Assign a spreadsheet to an AI teammate in Jira and get a trustworthy data quality report back.**

Business teams pass CSV and Excel exports through Jira every day: order lists, payroll files, campaign leads.
Bad rows (missing emails, duplicated orders, negative quantities, three date formats in one column) silently
break reports downstream. SheetSentinel is a Rovo agent you can **assign the work item to**. It reads the
attached file, checks it against the team's data contract, posts a report comment and opens fix sub-tasks.

**The numbers are never made up.** Every count, row number and score is computed by deterministic Forge code.
The agent only explains the results in plain English.

## What it does

| Surface | What happens |
|---|---|
| Assign to agent | Assign a work item with a CSV/XLSX attachment to **SheetSentinel**. It profiles the newest data file and posts a report. |
| Rovo chat | "What is wrong with this data file?" / "Create fix tasks" / "Make a cleaned copy of this file" |
| Cleaned copy | Saves `<name>.cleaned.csv` as a new attachment with only safe fixes (spacing, unambiguous dates, spelling variants, exact duplicates), re-checks it and posts the score before → after. The original is never changed. |
| Issue panel | Score, findings table, **Ask SheetSentinel** (opens Rovo chat), **Quick check (no AI)** and **Create cleaned copy** |
| Rovo skill | `validate-dataset` skill other agents can reuse |
| Rovo MCP | `list-data-attachments`, `profile-data-attachment` and `create-cleaned-copy` exposed through `rovo:mcp`: add them to any custom agent in Rovo Studio (Add tools → Connected apps → SheetSentinel) |

Checks: missing required columns, missing values, wrong types (number, integer, date, email, boolean),
out-of-range values, values outside an allowed list, regex patterns, unique keys and composite primary keys,
exact duplicate rows, mixed date formats, spelling that differs only by case or spaces, extreme outliers.
Handles UTF-8 and GBK/GB18030 CSV (Excel on Chinese Windows), TSV, XLSX and XLS (first sheet), up to 4 MB.

### Data contract in Confluence (recommended)

Teams already document their exports in Confluence. Write the contract as a normal Confluence table and
paste the page link into the work item description:

| Column | Required | Type | Unique | Min | Max | Allowed values | Pattern | Primary key |
|---|---|---|---|---|---|---|---|---|
| order_id | Yes | text | Yes | | | | `^SO-\d{5}$` | Yes |
| quantity | Yes | integer | | 1 | 50 | | | |
| status | Yes | text | | | | paid, shipped, refunded | | |

Headers are matched in English or Chinese (字段, 必填, 类型, 唯一, 最小值, 最大值, 允许值, 格式, 主键).
The page is read as the current user, so Confluence permissions apply. Ready-to-paste example:
[`sample-data/confluence-contract-page.html`](sample-data/confluence-contract-page.html).

### Data contract in the work item (alternative)

Put a JSON code block in the work item description:

```json
{
  "name": "Online orders export v1",
  "primaryKey": ["order_id"],
  "columns": {
    "order_id": { "required": true, "unique": true, "pattern": "^SO-\\d{5}$" },
    "quantity": { "required": true, "type": "integer", "min": 1, "max": 50 },
    "status":   { "allowed": ["paid", "shipped", "refunded"] }
  }
}
```

Full example: [`sample-data/data-contract.json`](sample-data/data-contract.json).

## Built with Forge

Modules: `rovo:agent`, `action` ×5 (3 exposed through `rovo:mcp`), `rovo:skill`, `rovo:mcp`, `jira:issuePanel` (UI Kit). Storage: Forge KVS.
Runs entirely on Atlassian: no external egress, no external LLM. Reads run as the user (`asUser`), so the agent
only sees what the person can see. Comments and sub-tasks are written as the app, so they are clearly attributed.

## Testing instructions (for judges)

1. Install with the installation link on a site with Jira, Confluence and Rovo (install into **both** Jira and Confluence).
2. Rovo → **Studio → Agents → SheetSentinel → Configuration → Surfaces**, turn on **Work item**
   (one-time step, needed before an agent can be assigned).
3. Create a work item and attach [`sample-data/orders_nov_2026.csv`](sample-data/orders_nov_2026.csv).
   Optional: create a Confluence page from `sample-data/confluence-contract-page.html` (copy the table, paste into a new page)
   and paste the page link into the work item description.
4. Assign the work item to **SheetSentinel**. After a short time, a report comment appears
   (score 86 without the contract, 45 with it).
5. Or open the **SheetSentinel** panel on the work item and click **Ask SheetSentinel** or **Quick check (no AI)**.
6. In Rovo chat, ask the agent to "make a cleaned copy". `orders_nov_2026.cleaned.csv` is attached and the comment shows 86 → 93.
7. Ask the agent to "create fix tasks". Sub-tasks labelled `sheetsentinel` are created for what still needs a human.

## Development

```bash
npm install
npm test                # engine tests (no Atlassian site needed)
forge register          # first time only, writes your app id into manifest.yml
forge deploy
forge install --demo-site
```

License: MIT
