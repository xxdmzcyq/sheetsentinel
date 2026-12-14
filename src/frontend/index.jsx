import React, { useEffect, useState } from 'react';
import ForgeReconciler, { Box, Button, Heading, Inline, Lozenge, SectionMessage, Spinner, Stack, Text, DynamicTable } from '@forge/react';
import { invoke, rovo } from '@forge/bridge';

const SEV = { high: 'removed', medium: 'moved', low: 'default' };

function ScoreBadge({ score }) {
  const appearance = score >= 90 ? 'success' : score >= 70 ? 'moved' : 'removed';
  return <Lozenge appearance={appearance} isBold>{`Score ${score}/100`}</Lozenge>;
}

const App = () => {
  const [state, setState] = useState({ loading: true });

  const load = async () => setState({ loading: false, ...(await invoke('getReport')) });
  useEffect(() => { load(); }, []);

  const runNow = async () => {
    setState((s) => ({ ...s, running: true, error: null }));
    const res = await invoke('runCheck');
    setState({ loading: false, ...res });
  };

  const cleanNow = async () => {
    setState((s) => ({ ...s, cleaning: true, error: null }));
    const res = await invoke('cleanCopy');
    setState({ loading: false, ...res });
  };

  const askAgent = () => rovo.open({
    type: 'forge',
    agentKey: 'sheet-sentinel',
    agentName: 'SheetSentinel',
    prompt: `Check the data file attached to ${state.issueKey}, post the quality report and tell me what to fix first.`,
  });

  if (state.loading) return <Spinner label="Loading" />;
  const r = state.report;

  return (
    <Stack space="space.200">
      <Inline space="space.100" alignBlock="center">
        <Button appearance="primary" onClick={askAgent}>Ask SheetSentinel</Button>
        <Button onClick={runNow} isDisabled={state.running || state.cleaning}>{state.running ? 'Checking…' : 'Quick check (no AI)'}</Button>
        <Button onClick={cleanNow} isDisabled={state.running || state.cleaning}>{state.cleaning ? 'Cleaning…' : 'Create cleaned copy'}</Button>
      </Inline>
      {state.cleaned && (
        <SectionMessage appearance="success">
          <Text>{`Saved ${state.cleaned.name}: score ${state.cleaned.before} → ${state.cleaned.after}. The original file was not changed.`}</Text>
        </SectionMessage>
      )}
      {state.contractWarning && <SectionMessage appearance="warning"><Text>{`Data contract not applied: ${state.contractWarning}`}</Text></SectionMessage>}
      {state.error && <SectionMessage appearance="error"><Text>{state.error}</Text></SectionMessage>}
      {!r && !state.error && (
        <SectionMessage appearance="information">
          <Text>Attach a CSV or Excel file, then assign this work item to SheetSentinel or click Ask SheetSentinel.</Text>
        </SectionMessage>
      )}
      {r && (
        <Stack space="space.100">
          <Heading size="small">{r.fileName}</Heading>
          <Inline space="space.100" alignBlock="center">
            <ScoreBadge score={r.score} />
            <Text>{`${r.rowCount} rows · ${r.columnCount} columns · ${r.severityCounts.high} high / ${r.severityCounts.medium} medium / ${r.severityCounts.low} low`}</Text>
          </Inline>
          {r.summary && <Box><Text>{r.summary}</Text></Box>}
          <DynamicTable
            head={{ cells: [{ key: 's', content: 'Severity' }, { key: 'c', content: 'Column' }, { key: 'm', content: 'Issue' }, { key: 'r', content: 'Rows' }] }}
            rows={r.findings.map((f, i) => ({
              key: `f${i}`,
              cells: [
                { key: 's', content: <Lozenge appearance={SEV[f.severity]}>{f.severity}</Lozenge> },
                { key: 'c', content: f.column || 'all' },
                { key: 'm', content: f.message },
                { key: 'r', content: f.sampleRows.join(', ') || '–' },
              ],
            }))}
            rowsPerPage={8}
            emptyView="No issues found"
          />
          <Text>{`Checked ${new Date(r.checkedAt).toLocaleString()} · ${r.contractSource ? `contract: ${r.contractSource.title}${r.contractSource.type === 'confluence' ? ' (Confluence)' : ''}` : 'automatic rules only'}`}</Text>
        </Stack>
      )}
    </Stack>
  );
};

ForgeReconciler.render(<React.StrictMode><App /></React.StrictMode>);
