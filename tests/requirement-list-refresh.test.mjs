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
