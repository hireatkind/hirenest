import assert from 'node:assert/strict';
import { test } from 'node:test';
import { filterDealRooms, getDealRoomScope } from '../dealRoomAccess.ts';

const vendor = '10000000-0000-4000-8000-000000000001';
const client = '20000000-0000-4000-8000-000000000002';
const preview = (method = 'GET') => ({ method, get: () => vendor });

test('only HQ can preview a vendor and the preview is read-only', async () => {
  const admin = () => ({
    from: () => ({
      select() { return this; },
      eq() { return this; },
      async maybeSingle() { return { data: { id: vendor, type: 'vendor' } }; },
    }),
  });
  assert.deepEqual(await getDealRoomScope(preview(), { role: 'admin', orgId: null }, admin),
    { kind: 'vendor', orgId: vendor });
  assert.equal(await getDealRoomScope(preview('POST'), { role: 'admin', orgId: null }, admin), null);
  assert.equal(await getDealRoomScope(preview(), { role: 'vendor_admin', orgId: vendor }, admin), null);
});

test('vendor and client views validate the current submission and the client-sharing gate', async () => {
  const rooms = ['own', 'stale', 'other'].map(id => ({
    id, submissionId: id, clientOrgId: client, vendorOrgId: id === 'other' ? 'other-vendor' : vendor,
  }));
  const verifiedFields = [];
  const admin = () => ({
    from(table) {
      assert.equal(table, 'submissions');
      return {
        select() { return this; },
        in(field, ids) {
          assert.equal(field, 'id');
          assert.deepEqual(ids, ['own', 'stale']);
          return this;
        },
        not(...args) {
          assert.deepEqual(args, ['shared_with_client_at', 'is', null]);
          return this;
        },
        async eq(field, value) {
          verifiedFields.push([field, value]);
          return { data: [{ id: 'own' }] };
        },
      };
    },
  });
  assert.deepEqual(await filterDealRooms(rooms, { kind: 'vendor', orgId: vendor }, admin), [rooms[0]]);
  assert.deepEqual(await filterDealRooms(rooms.slice(0, 2), { kind: 'client', orgId: client }, admin), [rooms[0]]);
  assert.deepEqual(verifiedFields, [['vendor_org_id', vendor], ['requirements.client_org_id', client]]);
  assert.deepEqual(await filterDealRooms(rooms, { kind: 'hq', orgId: null }, () => null), rooms);
  assert.deepEqual(await filterDealRooms(rooms, { kind: 'vendor', orgId: vendor }, () => null), []);
});
