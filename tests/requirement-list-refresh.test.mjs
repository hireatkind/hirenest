import assert from 'node:assert/strict';
import { test } from 'node:test';
import { refreshRequirementRows, clearRequirementListCache } from '../src/lib/requirementListRefresh.ts';

test('requirement list reload reuses unchanged rows and only reads new or edited details', async (t) => {
  const storage = new Map();
  const previousStorage = Object.getOwnPropertyDescriptor(globalThis, 'sessionStorage');
  Object.defineProperty(globalThis, 'sessionStorage', {
    configurable: true, value: {
      getItem: (key) => storage.get(key),
      setItem: (key, value) => storage.set(key, value),
      removeItem: (key) => storage.delete(key),
    },
  });
  t.after(() => {
    clearRequirementListCache();
    if (previousStorage) Object.defineProperty(globalThis, 'sessionStorage', previousStorage);
    else delete globalThis.sessionStorage;
  });

  const old = { id: 'old', updated_at: '1', title: 'Unchanged requirement' };
  const edited = { id: 'edited', updated_at: '1', status: 'open' };
  const removed = { id: 'removed', updated_at: '1', title: 'Revoked share' };
  let rows = [edited, old, removed];
  const detailRequests = [];
  const loadRows = async (ids) => {
    detailRequests.push(ids ?? 'all');
    return rows.filter(({ id }) => !ids || ids.includes(id));
  };
  const loadVersions = async () => rows.map(({ id, updated_at }) => ({ id, updated_at }));
  const first = await refreshRequirementRows('vendor-a', loadRows, loadVersions);
  assert.deepEqual(first, rows);
  assert.deepEqual(detailRequests, ['all']);

  // A fresh module has no in-memory state and must recover from tab storage.
  const reloaded = await import('../src/lib/requirementListRefresh.ts?reload');
  assert.deepEqual(await reloaded.refreshRequirementRows('vendor-a', loadRows, loadVersions), rows);
  assert.deepEqual(detailRequests, ['all']);

  const added = { id: 'added', updated_at: '2', title: 'New requirement' };
  rows = [added, { ...edited, updated_at: '2', status: 'on_hold' }, old];
  assert.deepEqual(await reloaded.refreshRequirementRows('vendor-a', loadRows, loadVersions), rows);
  assert.deepEqual(detailRequests, ['all', ['added', 'edited']]);

  rows = [];
  assert.deepEqual(await reloaded.refreshRequirementRows('vendor-b', loadRows, loadVersions), []);
  assert.deepEqual(detailRequests, ['all', ['added', 'edited'], 'all']);

  reloaded.clearRequirementListCache();
  assert.equal(storage.size, 0);
});

test('search reuses checked requirements and loads only missing or changed details', async (t) => {
  t.after(clearRequirementListCache);
  const initial = Array.from({ length: 600 }, (_, i) => ({
    id: String(i), updated_at: '1', title: `Requirement ${i}`, description: 'Detail '.repeat(150),
  }));
  const version = ({ id, updated_at }) => ({ id, updated_at });
  await refreshRequirementRows('agency-list', async () => initial, async () => initial.map(version));

  const unchanged = initial[10];
  const edited = { ...initial[20], updated_at: '2', title: 'Edited requirement' };
  const newRow = { ...initial[30], id: 'new' };
  const matches = [unchanged, edited, newRow];
  const detailReads = [];
  const search = key => refreshRequirementRows(
    key,
    async ids => {
      detailReads.push(ids);
      return matches.filter(row => ids.includes(row.id));
    },
    async () => matches.map(version),
    'agency-list',
  );
  assert.deepEqual(await search('search:first'), matches);
  assert.deepEqual(detailReads, [[edited.id, newRow.id]]);
  assert.deepEqual(
    await refreshRequirementRows('search:second', async () => assert.fail('No details should be requested'),
      async () => [version(unchanged)], 'agency-list'),
    [unchanged],
  );
});

test('an abandoned requirement search cancels its database request', async (t) => {
  process.env.VITE_SUPABASE_URL = 'https://supabase.test.invalid';
  process.env.VITE_SUPABASE_ANON_KEY = 'test-key';
  const controller = new AbortController();
  let requests = 0;
  t.mock.method(globalThis, 'fetch', async (input, init) => {
    const url = new URL(input);
    requests++;
    assert.equal(url.pathname, '/rest/v1/requirements');
    assert.equal(url.searchParams.get('title'), 'ilike.%Fabric%');
    controller.abort();
    init.signal.throwIfAborted();
  });

  const { fetchRequirements } = await import('../src/api/requirements.ts');
  await assert.rejects(fetchRequirements({
    search: 'Fabric', forVendor: false, cacheScope: 'search-abort-fixture', signal: controller.signal,
  }), { name: 'AbortError' });
  assert.equal(requests, 1);
});
