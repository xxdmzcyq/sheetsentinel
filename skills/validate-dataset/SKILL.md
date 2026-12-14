---
name: validate-dataset
description: Check a CSV or Excel file attached to a Jira work item for data quality problems (missing values, duplicates, wrong types, out-of-range or disallowed values, mixed date formats) and explain the results without inventing numbers.
license: MIT
---

# Validate a dataset attached to a Jira work item

Use this skill when someone asks whether a spreadsheet, export or data file on a work item is correct,
clean, complete or ready for reporting.

## Steps

1. Call `list-data-attachments` with the work item key. If there are no data files, say so and stop.
2. Pick the newest file unless the user named another one.
3. Call `profile-data-attachment` with the key and the attachment id.
4. Answer with:
   - one line: file name, score out of 100 and verdict (ready / usable with fixes / not ready);
   - up to five findings, most severe first, each with the column, what is wrong and example row numbers;
   - the single most useful next step.

## Rules

- Every number must come from the tool output. Never estimate or recalculate.
- Row numbers already match the spreadsheet (the header is row 1). Do not shift them.
- If `contractUsed` is false, mention that only automatic checks ran and that a JSON data contract
  in the work item description enables stricter checks.
- If a tool returns `ok: false`, report the error message and what the user can do about it.
