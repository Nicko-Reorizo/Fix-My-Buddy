import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import { act, create } from 'react-test-renderer';
import { MemoryRouter, Route, Routes, useNavigate } from 'react-router-dom';
import { createServer } from 'vite';
import react from '@vitejs/plugin-react';
import { fileURLToPath } from 'node:url';

function deferred() {
  let resolve;
  const promise = new Promise(yes => { resolve = yes; });
  return { promise, resolve };
}

async function workspace(t, options = {}) {
  const vite = await createServer({
    configFile: false, root: fileURLToPath(new URL('../', import.meta.url)), plugins: [react()],
    server: { middlewareMode: true, watch: null, hmr: { port: 0 } },
    optimizeDeps: { noDiscovery: true, include: [] },
  });
  const originalWindow = globalThis.window;
  globalThis.window = new EventTarget();
  let tree, context, navigate;
  t.after(async () => {
    if (tree) await act(async () => tree.unmount());
    t.mock.timers.reset();
    globalThis.window = originalWindow;
    await vite.close();
  });
  const { Providers } = await vite.ssrLoadModule('/src/pages/customer/Providers.jsx');
  const { AppContext } = await vite.ssrLoadModule('/src/context/appContextValue.js');
  const { demoApi } = await vite.ssrLoadModule('/src/demo/localApi.js');
  const { sampleLocation } = await vite.ssrLoadModule('/src/demo/fixtures.js');
  const provider = { ...demoApi.provider(), name: 'QA available mechanic' };
  const fresh = { ...provider, estimate: { ...provider.estimate, id: 'fresh-quote' } };
  const empty = { providers: [], recommendedProviderId: null };
  const found = { providers: [provider], recommendedProviderId: provider.id };
  const calls = [];
  let searchResponse = options.searchResponse || (() => Response.json(empty));
  let quoteResponse = options.quoteResponse || (() => Response.json({ provider: fresh }));
  t.mock.method(globalThis, 'fetch', async (input, requestOptions) => {
    const path = new URL(String(input), 'http://localhost').pathname;
    const call = { path, ...requestOptions, body: JSON.parse(requestOptions.body) };
    calls.push(call);
    if (path.endsWith('/search')) return searchResponse(call);
    if (path.endsWith('/quote')) return quoteResponse(call);
    throw new Error('Unexpected network request in provider test.');
  });
  const request = {
    serviceType: 'mechanic', vehicleId: 'qa-vehicle', issueType: 'Battery', notes: '', landmark: '',
    matchingMode: options.matchingMode || 'manual', ...options.request,
  };
  function Harness() {
    const [providers, setSearchProviders] = React.useState([]);
    const [selectedProviderId, setSelectedProviderId] = React.useState('');
    const [providerFilters, setProviderFilters] = React.useState({
      radiusKm: 5, minimumRating: 0, maximumVisitPrice: '', verifiedOnly: false, specialty: '', sort: 'eta',
    });
    navigate = useNavigate();
    context = { request, location: sampleLocation, providerFilters, setProviderFilters,
      providers, setSearchProviders, selectedProviderId, setSelectedProviderId };
    return React.createElement(AppContext.Provider, { value: context },
      React.createElement(Routes, null,
        React.createElement(Route, { path: '/providers', element: React.createElement(Providers) }),
        React.createElement(Route, { path: '/confirm-request', element: React.createElement('p', null, 'Final confirmation') }),
        React.createElement(Route, { path: '/request', element: React.createElement('p', null, 'Request page') }),
      ));
  }
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: Date.now() });
  await act(async () => {
    tree = create(React.createElement(MemoryRouter, {
      initialEntries: ['/providers'], future: { v7_startTransition: true, v7_relativeSplatPath: true },
    }, React.createElement(Harness)));
  });
  return {
    provider, fresh, empty, found, get context() { return context; },
    text: () => JSON.stringify(tree.toJSON()),
    searches: () => calls.filter(call => call.path.endsWith('/search')),
    quotes: () => calls.filter(call => call.path.endsWith('/quote')),
    respondWith(response) { searchResponse = response; },
    quoteWith(response) { quoteResponse = response; },
    async advance(ms) { await act(async () => t.mock.timers.tick(ms)); },
    async retry() {
      const button = tree.root.findAllByType('button').find(item => item.children.includes('Try again'));
      assert.ok(button, 'the user can retry from the rendered empty/error screen');
      await act(async () => button.props.onClick());
    },
    async filters(next) { await act(async () => context.setProviderFilters(current => ({ ...current, ...next }))); },
    async leave() { await act(async () => navigate('/request')); },
  };
}

test('empty search polls for a full minute, then the retry button starts a fresh live search', async t => {
  const w = await workspace(t);
  assert.match(w.text(), /Looking for available buddies/);
  await w.advance(1000);
  assert.match(w.text(), /Looking for available buddies/);
  assert.equal(w.searches().length, 1);
  await w.advance(4000);
  for (let step = 0; step < 10; step += 1) await w.advance(5000);
  await w.advance(4999);
  assert.match(w.text(), /Looking for available buddies/);
  assert.equal(w.searches().length, 12);
  await w.advance(1);
  assert.match(w.text(), /No buddies nearby yet/);
  assert.doesNotMatch(w.text(), /Looking for available buddies/);
  assert.equal(w.context.providers.length, 0);
  await w.retry();
  assert.match(w.text(), /Looking for available buddies/);
  assert.equal(w.searches().length, 13);
  w.respondWith(() => Response.json(w.found));
  await w.advance(5000);
  assert.match(w.text(), /QA available mechanic/);
  assert.doesNotMatch(w.text(), /Looking for available buddies|No buddies nearby yet/);
  assert.equal(w.context.providers[0].id, w.provider.id);
  assert.equal(w.quotes().length, 0, 'manual mode keeps provider selection with the customer');
  await w.advance(60000);
  assert.equal(w.searches().length, 14, 'finding a mechanic stops polling');
  for (const call of w.searches()) {
    assert.equal(call.credentials, 'include');
    assert.equal(call.cache, 'no-store');
    assert.equal(call.body.location.latitude, w.context.location.latitude);
    assert.equal(call.body.filters.radiusKm, 5);
  }
});

test('a mechanic appearing later is found early and auto matching waits for a fresh quote', async t => {
  const quote = deferred();
  const w = await workspace(t, { matchingMode: 'auto', quoteResponse: () => quote.promise });
  await w.advance(5000);
  w.respondWith(() => Response.json(w.found));
  await w.advance(5000);
  assert.equal(w.searches().length, 3);
  assert.equal(w.quotes().length, 1);
  assert.match(w.text(), /Confirming/);
  assert.doesNotMatch(w.text(), /Final confirmation/);
  await act(async () => quote.resolve(Response.json({ provider: w.fresh })));
  assert.match(w.text(), /Final confirmation/);
  assert.equal(w.context.selectedProviderId, w.fresh.id);
  assert.equal(w.context.providers[0].estimate.id, 'fresh-quote');
  await w.advance(60000);
  assert.equal(w.searches().length, 3);
});

test('available providers without a server recommendation remain selectable without automatic confirmation', async t => {
  const w = await workspace(t, { matchingMode: 'auto' });
  w.respondWith(() => Response.json({ providers: [w.provider], recommendedProviderId: null }));
  await w.advance(5000);
  assert.match(w.text(), /QA available mechanic/);
  assert.match(w.text(), /No automatic match was returned/);
  assert.doesNotMatch(w.text(), /Final confirmation/);
  assert.equal(w.quotes().length, 0);
});

for (const status of [401, 429, 500]) {
  test('HTTP ' + status + ' remains an error, stops polling, and can be retried', async t => {
    const w = await workspace(t, { searchResponse: () => Response.json({}, { status }) });
    assert.match(w.text(), /Could not load buddies/);
    assert.doesNotMatch(w.text(), /No buddies nearby yet/);
    await w.advance(60000);
    assert.equal(w.searches().length, 1);
    w.respondWith(() => Response.json(w.found));
    await w.retry();
    assert.match(w.text(), /QA available mechanic/);
    assert.equal(w.searches().length, 2);
  });
}

test('the minute deadline aborts an active search and ignores a late mechanic result', async t => {
  const pending = deferred();
  const w = await workspace(t, { matchingMode: 'auto' });
  w.respondWith(() => pending.promise);
  await w.advance(5000);
  assert.equal(w.searches().length, 2);
  await w.advance(55000);
  assert.equal(w.searches()[1].signal.aborted, true);
  assert.match(w.text(), /No buddies nearby yet/);
  await act(async () => pending.resolve(Response.json(w.found)));
  assert.match(w.text(), /No buddies nearby yet/);
  assert.equal(w.context.providers.length, 0);
  assert.equal(w.quotes().length, 0);
});

test('leaving the search aborts quote confirmation and prevents a late redirect or draft update', async t => {
  const pending = deferred();
  const w = await workspace(t, { matchingMode: 'auto' });
  w.respondWith(() => Response.json(w.found));
  w.quoteWith(() => pending.promise);
  await w.advance(5000);
  assert.equal(w.quotes().length, 1);
  await w.leave();
  assert.equal(w.quotes()[0].signal.aborted, true);
  await act(async () => pending.resolve(Response.json({ provider: w.fresh })));
  await w.advance(60000);
  assert.match(w.text(), /Request page/);
  assert.doesNotMatch(w.text(), /Final confirmation/);
  assert.equal(w.context.providers.length, 0);
  assert.equal(w.context.selectedProviderId, '');
});

test('filter changes cancel the old search, use the new radius, and reset the full deadline', async t => {
  const old = deferred();
  const w = await workspace(t, { searchResponse: () => old.promise });
  await w.advance(30000);
  w.respondWith(() => Response.json(w.empty));
  await w.filters({ radiusKm: 15 });
  assert.equal(w.searches()[0].signal.aborted, true);
  assert.equal(w.searches()[1].body.filters.radiusKm, 15);
  await act(async () => old.resolve(Response.json(w.found)));
  assert.match(w.text(), /Looking for available buddies/);
  assert.equal(w.context.providers.length, 0);
  for (let step = 0; step < 11; step += 1) await w.advance(5000);
  await w.advance(4999);
  assert.match(w.text(), /Looking for available buddies/);
  await w.advance(1);
  assert.match(w.text(), /No buddies nearby yet/);
  assert.match(w.text(), /15/);
});

test('incomplete request details show setup guidance without sending availability requests', async t => {
  const w = await workspace(t, { request: { vehicleId: '' } });
  assert.match(w.text(), /Tell us what you need/);
  await w.advance(60000);
  assert.equal(w.searches().length, 0);
});

test('no valid API response within the minute produces a retryable timeout rather than false empty results', async t => {
  const pending = deferred();
  const w = await workspace(t, { searchResponse: () => pending.promise });
  await w.advance(60000);
  assert.equal(w.searches()[0].signal.aborted, true);
  assert.match(w.text(), /Could not load buddies/);
  assert.match(w.text(), /Provider search timed out/);
  assert.doesNotMatch(w.text(), /No buddies nearby yet/);
  await act(async () => pending.resolve(Response.json(w.empty)));
  assert.match(w.text(), /Could not load buddies/);
});
