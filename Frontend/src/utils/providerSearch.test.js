import test from 'node:test';
import assert from 'node:assert/strict';
import { setImmediate as settle } from 'node:timers/promises';
import { waitForAvailableProviders } from './providerSearch.js';
import { createJsonRequest } from './apiRequest.js';
import { createProviderApi } from './providerApi.js';

const empty = { providers: [], recommendedProviderId: null };
const found = { providers: [{ id: 'qa-mechanic', name: 'QA mechanic', verified: true }], recommendedProviderId: 'qa-mechanic' };
const details = {
  serviceType: 'mechanic', vehicleId: 'qa-vehicle', issueType: 'Battery', notes: '', landmark: '',
  location: { latitude: 13.62, longitude: 123.19 },
  filters: { radiusKm: 5, minimumRating: 0, maximumVisitPrice: '', verifiedOnly: false, specialty: '', sort: 'eta' },
};
function clock(t) { t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: Date.now() }); }
async function advance(t, milliseconds) { t.mock.timers.tick(milliseconds); await settle(); }
function deferred() {
  let resolve, reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

test('live search repeats the actual API request and returns newly available mechanics immediately', async t => {
  clock(t);
  const calls = [];
  const api = createProviderApi(createJsonRequest({ baseUrl: '/api', fetcher: async (url, options) => {
    calls.push({ url, options, at: Date.now() });
    return Response.json(calls.length === 3 ? found : empty);
  } }));
  const task = waitForAvailableProviders(signal => api.searchProviders(details, signal));
  await settle();
  assert.equal(calls.length, 1);
  await advance(t, 5000);
  assert.equal(calls.length, 2);
  await advance(t, 5000);
  assert.deepEqual(await task, found);
  assert.equal(calls.length, 3);
  for (const call of calls) {
    assert.equal(call.url, '/api/providers/search');
    assert.equal(call.options.credentials, 'include');
    assert.equal(call.options.cache, 'no-store');
    assert.deepEqual(JSON.parse(call.options.body), details);
  }
  assert.deepEqual(calls.map(call => call.at - calls[0].at), [0, 5000, 10000]);
  await advance(t, 60000);
  assert.equal(calls.length, 3, 'finding a match stops all further polling');
});

test('empty results are rechecked for the full minute before returning the real empty response', async t => {
  clock(t);
  let calls = 0, result;
  const task = waitForAvailableProviders(async () => { calls += 1; return empty; }).then(value => { result = value; return value; });
  await settle();
  for (let step = 0; step < 11; step += 1) await advance(t, 5000);
  await advance(t, 4999);
  assert.equal(calls, 12);
  assert.equal(result, undefined);
  await advance(t, 1);
  assert.equal(await task, empty);
  await advance(t, 60000);
  assert.equal(calls, 12);
});

test('slow searches never overlap, the deadline aborts active work, and late matches are ignored', async t => {
  clock(t);
  const first = deferred(), second = deferred();
  let calls = 0, activeSignal;
  const task = waitForAvailableProviders(signal => {
    activeSignal = signal;
    calls += 1;
    return calls === 1 ? first.promise : second.promise;
  });
  await advance(t, 10000);
  assert.equal(calls, 1);
  first.resolve(empty);
  await settle();
  await advance(t, 4999);
  assert.equal(calls, 1);
  await advance(t, 1);
  assert.equal(calls, 2);
  await advance(t, 45000);
  assert.equal(await task, empty);
  assert.equal(activeSignal.aborted, true);
  second.resolve(found);
  await settle();
  await advance(t, 60000);
  assert.equal(calls, 2);
});

test('a deadline with no valid server response is a timeout error, not no mechanics found', async t => {
  clock(t);
  const pending = deferred();
  let activeSignal;
  const task = waitForAvailableProviders(signal => { activeSignal = signal; return pending.promise; });
  const rejected = assert.rejects(task, error => error.code === 'timeout');
  await advance(t, 60000);
  await rejected;
  assert.equal(activeSignal.aborted, true);
  pending.reject(new Error('Late network failure'));
  await settle();
});

test('cancellation before or during a request stops the search without accepting late results', async t => {
  clock(t);
  const cancelled = new AbortController();
  cancelled.abort();
  let calls = 0;
  await assert.rejects(waitForAvailableProviders(async () => { calls += 1; return found; }, cancelled.signal), { name: 'AbortError' });
  assert.equal(calls, 0);
  const controller = new AbortController(), pending = deferred();
  let activeSignal;
  const task = waitForAvailableProviders(signal => { calls += 1; activeSignal = signal; return pending.promise; }, controller.signal);
  const rejected = assert.rejects(task, { name: 'AbortError' });
  controller.abort();
  await rejected;
  assert.equal(activeSignal.aborted, true);
  pending.resolve(found);
  await advance(t, 60000);
  assert.equal(calls, 1);
});

test('authentication, rate-limit and server errors remain errors and do not cause blind retries', async t => {
  clock(t);
  let calls = 0;
  for (const status of [401, 403, 429, 500]) {
    const failure = Object.assign(new Error('Search failed'), { status });
    await assert.rejects(waitForAvailableProviders(async () => { calls += 1; throw failure; }), error => error === failure);
  }
  await advance(t, 60000);
  assert.equal(calls, 4);
});

test('leaving during the polling delay cancels the next request', async t => {
  clock(t);
  const controller = new AbortController();
  let calls = 0;
  const task = waitForAvailableProviders(async () => { calls += 1; return empty; }, controller.signal);
  await settle();
  const rejected = assert.rejects(task, { name: 'AbortError' });
  await advance(t, 3000);
  controller.abort();
  await rejected;
  await advance(t, 60000);
  assert.equal(calls, 1);
});

test('retry creates a new full search window rather than reusing the expired deadline', async t => {
  clock(t);
  const first = waitForAvailableProviders(async () => empty);
  await settle();
  await advance(t, 60000);
  assert.equal(await first, empty);
  let response = empty, result;
  const retry = waitForAvailableProviders(async () => response).then(value => { result = value; return value; });
  await settle();
  for (let step = 0; step < 11; step += 1) await advance(t, 5000);
  await advance(t, 4999);
  assert.equal(result, undefined);
  response = found;
  await advance(t, 1);
  assert.equal(await retry, empty, 'a match arriving at the deadline cannot bypass expiry');
  assert.equal(await waitForAvailableProviders(async () => found), found);
});
