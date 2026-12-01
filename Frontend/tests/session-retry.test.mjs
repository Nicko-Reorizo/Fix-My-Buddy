import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import { act, create } from 'react-test-renderer';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { createServer } from 'vite';
import react from '@vitejs/plugin-react';
import { fileURLToPath } from 'node:url';

function deferred() {
  let resolve, reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

async function workspace(t, { role = 'customer', initialResponse } = {}) {
  const vite = await createServer({
    configFile: false,
    root: fileURLToPath(new URL('../', import.meta.url)),
    plugins: [react()],
    server: { middlewareMode: true, watch: null, hmr: false },
    optimizeDeps: { noDiscovery: true, include: [] },
  });
  const previousWindow = globalThis.window;
  globalThis.window = new EventTarget();
  let tree, auth, mounts = 0;
  t.after(async () => {
    if (tree) await act(async () => tree.unmount());
    await vite.close();
    globalThis.window = previousWindow;
  });
  const { AuthProvider } = await vite.ssrLoadModule('/src/context/AuthProvider.jsx');
  const { AuthContext } = await vite.ssrLoadModule('/src/context/authContextValue.js');
  const { LocaleContext } = await vite.ssrLoadModule('/src/context/localeContext.js');
  const { RoleGuard } = await vite.ssrLoadModule('/src/components/auth/RoleGuard.jsx');
  const { SessionNotice } = await vite.ssrLoadModule('/src/components/auth/SessionNotice.jsx');
  const { authService } = await vite.ssrLoadModule('/src/services/authService.js');
  const user = { id: `${role}-1`, name: 'Session Test', role };
  let response = initialResponse === undefined ? user : initialResponse;
  t.mock.method(authService, 'session', () => response instanceof Error ? Promise.reject(response) : Promise.resolve(response));

  function DraftForm() {
    const [draft, setDraft] = React.useState('');
    React.useEffect(() => { mounts += 1; }, []);
    return React.createElement('input', {
      'data-testid': 'session-draft', value: draft,
      onChange: event => setDraft(event.target.value),
    });
  }
  function Screen() {
    auth = React.useContext(AuthContext);
    return React.createElement(React.Fragment, null,
      React.createElement(SessionNotice),
      React.createElement(Routes, null,
        React.createElement(Route, {
          path: '/protected',
          element: React.createElement(RoleGuard, { allowedRoles: [role], requireSession: true }, React.createElement(DraftForm)),
        }),
        React.createElement(Route, { path: '/signin', element: React.createElement('p', null, 'Sign in screen') }),
      ),
    );
  }
  await act(async () => {
    tree = create(React.createElement(MemoryRouter, {
      initialEntries: ['/protected'], future: { v7_startTransition: true, v7_relativeSplatPath: true },
    }, React.createElement(LocaleContext.Provider, { value: { t: text => text } },
      React.createElement(AuthProvider, null, React.createElement(Screen)))));
  });
  const draftInput = () => tree.root.findAllByProps({ 'data-testid': 'session-draft' })[0];
  return {
    user, get auth() { return auth; }, get mounts() { return mounts; }, draftInput,
    text: () => JSON.stringify(tree.toJSON()),
    respondWith(nextResponse) { response = nextResponse; },
    async typeDraft(value) { await act(async () => draftInput().props.onChange({ target: { value } })); },
    async backgroundCheck() { await act(async () => window.dispatchEvent(new Event('fixmybuddy:session-expired'))); },
    async retry() {
      const button = tree.root.findAllByType('button').find(item => item.children.includes('Retry session check'));
      assert.ok(button, 'the rendered session notice or guard offers retry');
      await act(async () => button.props.onClick());
    },
  };
}

for (const role of ['customer', 'mechanic']) {
  test(`${role} session retry preserves the mounted form and unsaved input while pending and after recovery`, async t => {
    const w = await workspace(t, { role });
    await w.typeDraft('Unsaved roadside details');
    w.respondWith(new Error('Temporary connection failure.'));
    await w.backgroundCheck();
    assert.match(w.text(), /Temporary connection failure/);
    const pending = deferred();
    w.respondWith(pending.promise);
    await w.retry();
    assert.ok(w.draftInput(), 'retry must not replace an authenticated page with a loading screen');
    assert.equal(w.draftInput().props.value, 'Unsaved roadside details');
    assert.equal(w.auth.sessionStatus, 'authenticated');
    await act(async () => pending.resolve(w.user));
    assert.equal(w.draftInput().props.value, 'Unsaved roadside details');
    assert.equal(w.mounts, 1);
    assert.equal(w.auth.sessionError, '');
  });
}

test('a failed retry keeps the known account and draft, but a confirmed missing session still redirects', async t => {
  const w = await workspace(t);
  await w.typeDraft('Keep these details until I save them');
  w.respondWith(new Error('First connection failure.'));
  await w.backgroundCheck();
  w.respondWith(new Error('Connection still unavailable.'));
  await w.retry();
  assert.equal(w.auth.user.id, w.user.id);
  assert.equal(w.auth.sessionStatus, 'authenticated');
  assert.ok(w.draftInput(), 'a network failure does not prove that an existing session expired');
  assert.equal(w.draftInput().props.value, 'Keep these details until I save them');
  assert.match(w.text(), /Connection still unavailable/);
  assert.equal(w.mounts, 1);
  w.respondWith(null);
  await w.retry();
  assert.equal(w.auth.user, null);
  assert.equal(w.auth.sessionStatus, 'guest');
  assert.equal(w.draftInput(), undefined);
  assert.match(w.text(), /Sign in screen/);
});

test('unknown visitors remain blocked during the initial session check and its retry', async t => {
  const initial = deferred();
  const w = await workspace(t, { initialResponse: initial.promise });
  assert.equal(w.auth.sessionStatus, 'loading');
  assert.equal(w.draftInput(), undefined);
  await act(async () => initial.reject(new Error('Initial session check failed.')));
  assert.equal(w.auth.sessionStatus, 'error');
  assert.equal(w.draftInput(), undefined);
  const pending = deferred();
  w.respondWith(pending.promise);
  await w.retry();
  assert.equal(w.auth.sessionStatus, 'loading');
  assert.equal(w.draftInput(), undefined);
  await act(async () => pending.resolve(w.user));
  assert.equal(w.auth.sessionStatus, 'authenticated');
  assert.ok(w.draftInput());
  assert.equal(w.mounts, 1);
});

for (const outcome of ['missing', 'failure']) {
  test(`an old retry ${outcome} cannot replace a newer signed-in account`, async t => {
    const w = await workspace(t);
    await w.typeDraft('Current form draft');
    w.respondWith(new Error('Temporary connection failure.'));
    await w.backgroundCheck();
    const pending = deferred();
    w.respondWith(pending.promise);
    await w.retry();
    const newerUser = { ...w.user, id: 'newer-account' };
    await act(async () => w.auth.acceptUser(newerUser));
    await act(async () => {
      if (outcome === 'missing') pending.resolve(null);
      else pending.reject(new Error('Old connection failure.'));
    });
    assert.equal(w.auth.user.id, newerUser.id);
    assert.equal(w.auth.sessionStatus, 'authenticated');
    assert.equal(w.auth.sessionError, '');
    assert.ok(w.draftInput());
    assert.equal(w.draftInput().props.value, 'Current form draft');
    assert.equal(w.mounts, 1);
  });
}
