import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import { act, create } from 'react-test-renderer';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { createServer } from 'vite';
import react from '@vitejs/plugin-react';
import { fileURLToPath } from 'node:url';

async function workspace(t) {
  const vite = await createServer({ configFile: false, root: fileURLToPath(new URL('../', import.meta.url)),
    plugins: [react(), { name: 'test-leaflet', enforce: 'pre',
      resolveId: source => source === 'leaflet' ? '\0test-leaflet' : undefined,
      load: id => id === '\0test-leaflet' ? 'export default {};' : undefined }],
    server: { middlewareMode: true, watch: null, hmr: false }, ssr: { noExternal: ['leaflet'] } });
  let tree;
  t.mock.timers.enable({ apis: ['setInterval'] });
  t.after(async () => {
    if (tree) await act(async () => tree.unmount());
    t.mock.timers.reset();
    await vite.close();
  });
  const pages = await vite.ssrLoadModule('/src/pages/mechanic/LiveWorkspace.jsx');
  const { mechanicService } = await vite.ssrLoadModule('/src/services/mechanic/mechanicService.js');
  return { mechanicService, text: () => JSON.stringify(tree.toJSON()), get tree() { return tree; },
    async mount(name, path, pattern = path) {
      await act(async () => { tree = create(React.createElement(MemoryRouter, {
        initialEntries: [path], future: { v7_startTransition: true, v7_relativeSplatPath: true },
      }, React.createElement(Routes, null, React.createElement(Route, { path: pattern, element: React.createElement(pages[name]) })))); });
    } };
}
const sampleJob = { id: 'qa-job', reference: 'QA-JOB', status: 'in_progress', type: 'repair', service: 'Battery',
  customer: { name: 'QA sample customer' }, vehicle: 'Sample car', description: 'Isolated fixture',
  visitEstimate: 450, estimatedNet: 427.5, mechanicState: { updates: [] } };
const event = () => ({ preventDefault() {} });
const messageInput = w => w.tree.root.findAllByType('textarea').find(input => input.props.name === 'message');
const progressForm = w => w.tree.root.findAllByType('form').find(form => form.findAllByType('textarea').some(input => input.props.name === 'message'));

test('jobs retry recovers from initial/poll errors, deduplicates requests, retains loaded cards and handles empty results', async t => {
  const w = await workspace(t);
  let mode = 'error', resolveLoad, calls = 0;
  t.mock.method(w.mechanicService, 'getJobs', async () => {
    calls += 1;
    if (mode === 'error') throw new Error('QA jobs unavailable');
    return new Promise(resolve => { resolveLoad = resolve; });
  });
  await w.mount('LiveJobs', '/mechanic/jobs');
  assert.match(w.text(), /QA jobs unavailable/);
  const retry = () => w.tree.root.findAllByType('button').find(button => button.children.includes('Retry jobs') || button.children.includes('Retrying jobs…'));
  assert.equal(retry().props.disabled, false);
  mode = 'pending';
  await act(async () => { void retry().props.onClick(); void retry().props.onClick(); });
  assert.equal(calls, 2, 'one initial request plus one retry');
  assert.equal(retry().props.disabled, true);
  assert.match(w.text(), /Retrying your roadside jobs/);
  await act(async () => t.mock.timers.tick(5000));
  assert.equal(calls, 2, 'polling cannot overlap a manual retry');
  await act(async () => resolveLoad([sampleJob]));
  assert.match(w.text(), /QA sample customer/);
  assert.doesNotMatch(w.text(), /QA jobs unavailable/);
  mode = 'error';
  await act(async () => t.mock.timers.tick(5000));
  assert.match(w.text(), /QA jobs unavailable/);
  assert.match(w.text(), /QA sample customer/, 'failed polling preserves previously loaded cards');
  mode = 'pending';
  await act(async () => { void retry().props.onClick(); });
  await act(async () => resolveLoad([]));
  assert.match(w.text(), /No jobs assigned yet/);
  assert.doesNotMatch(w.text(), /QA sample customer|QA jobs unavailable/);
});

test('failed progress save retains the exact draft; polling and double clicks cannot lose or duplicate it', async t => {
  const w = await workspace(t);
  t.mock.method(w.mechanicService, 'getJob', async () => sampleJob);
  let fail = true, resolveSave;
  const sent = [];
  t.mock.method(w.mechanicService, 'updateJobProgress', async (id, details) => {
    sent.push({ id, ...details });
    if (fail) throw new Error('QA progress save failed');
    return new Promise(resolve => { resolveSave = resolve; });
  });
  await w.mount('LiveJob', '/mechanic/jobs/qa-job/progress', '/mechanic/jobs/:jobId/progress');
  const draft = '  Battery replaced.\nChecking charging voltage.  ';
  await act(async () => messageInput(w).props.onChange({ target: { value: draft } }));
  await act(async () => progressForm(w).props.onSubmit(event()));
  assert.equal(messageInput(w).props.value, draft);
  assert.equal(messageInput(w).props.disabled, false);
  assert.match(w.text(), /QA progress save failed/);
  assert.ok(w.tree.root.findAll(node => node.props.role === 'alert').length > 0);
  fail = false;
  let first, second;
  await act(async () => {
    const submit = progressForm(w).props.onSubmit;
    first = submit(event()); second = submit(event());
  });
  assert.equal(sent.length, 2, 'one failed attempt plus exactly one retry');
  assert.deepEqual(sent[1], { id: 'qa-job', message: draft });
  assert.equal(messageInput(w).props.disabled, true);
  assert.equal(messageInput(w).props.value, draft);
  await act(async () => t.mock.timers.tick(5000));
  assert.equal(messageInput(w).props.value, draft, 'background polling preserves the pending draft');
  await act(async () => { resolveSave(sampleJob); await first; await second; });
  assert.equal(messageInput(w).props.value, '');
  assert.match(w.text(), /Saved\./);
  await act(async () => progressForm(w).props.onSubmit(event()));
  assert.equal(sent.length, 2, 'empty drafts cannot submit');
});

test('confirmed progress save clears the draft even if refreshing fails and explains the saved/stale result', async t => {
  const w = await workspace(t);
  let saved = false;
  t.mock.method(w.mechanicService, 'getJob', async () => {
    if (saved) throw new Error('QA refresh failed');
    return sampleJob;
  });
  const mutation = t.mock.method(w.mechanicService, 'updateJobProgress', async () => { saved = true; return sampleJob; });
  await w.mount('LiveJob', '/mechanic/jobs/qa-job/progress', '/mechanic/jobs/:jobId/progress');
  await act(async () => messageInput(w).props.onChange({ target: { value: 'Confirmed update' } }));
  await act(async () => progressForm(w).props.onSubmit(event()));
  assert.equal(messageInput(w).props.value, '');
  assert.equal(mutation.mock.calls.length, 1);
  assert.match(w.text(), /Saved, but the latest job details could not be loaded/);
  assert.match(w.text(), /QA refresh failed/);
  assert.match(w.text(), /QA sample customer/, 'loaded job is retained while refresh is unavailable');
});
