import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import { privacyIdentity, readPrivacyDashboard, requirePrivacyAccess } from '../privacyAccess.ts';

test('privacy API requires verified users and reserves governance actions for admins', async () => {
  async function authorize({ role, method, path }) {
    const outcome = {};
    const middleware = requirePrivacyAccess(async (_request, options) => {
      assert.deepEqual(options, { strict: true });
      return role
        ? { ok: true, role, userId: 'account', orgId: 'agency-a' }
        : { ok: false, status: 401, message: 'Authentication required.' };
    });
    const response = {
      locals: {},
      set(name, value) { outcome[name] = value; return this; },
      status(status) { outcome.status = status; return this; },
      json(body) { outcome.body = body; return this; },
    };
    await middleware({ method, path, headers: { 'x-hirenest-role': 'admin' } }, response, () => {
      outcome.actor = response.locals.privacyActor;
    });
    assert.equal(outcome['Cache-Control'], 'private, no-store');
    return outcome;
  }
  assert.equal((await authorize({ method: 'GET', path: '/dashboard' })).status, 401);
  for (const role of ['vendor_admin', 'vendor_recruiter', 'client_manager', 'candidate', 'recruiter']) {
    assert.equal((await authorize({ role, method: 'GET', path: '/dashboard' })).actor.role, role);
    for (const path of ['/requests', '/acknowledgements']) {
      assert.equal((await authorize({ role, method: 'POST', path })).actor.role, role);
    }
    for (const path of ['/notices', '/requests/update', '/retention/policies', '/deletion-jobs/run', '/sharing-guard/evaluate', '/incidents']) {
      assert.equal((await authorize({ role, method: 'POST', path })).status, 403);
    }
  }
  assert.equal((await authorize({ role: 'admin', method: 'POST', path: '/incidents' })).actor.role, 'admin');
});

test('self service reads only the signed-in identity and never queries governance collections', async () => {
  const identity = privacyIdentity({ userId: 'person-a', orgId: 'agency-a', role: 'vendor_admin' });
  const scope = { tenantId: identity.tenantId, requesterRef: identity.userRef, subjectRefs: [identity.userRef] };
  const ours = {
    tenantId: 'agency-a', requesterRef: 'user_person-a', subjectRef: 'user_person-a',
    notes: 'internal notes', decision: 'internal decision', assignedTo: 'HQ Officer',
  };
  const anotherAgency = { ...ours, tenantId: 'agency-b' };
  const teammate = { ...ours, requesterRef: 'user_person-b', subjectRef: 'user_person-b' };
  const governanceRead = async () => [42];
  const source = {
    listNotices: async () => [
      { noticeId: 'published', status: 'active', effectiveAt: '2020-01-01', publishedBy: 'Internal Admin' },
      { noticeId: 'draft', status: 'draft', effectiveAt: '2020-01-01' },
      { noticeId: 'scheduled', status: 'active', effectiveAt: '2099-01-01' },
    ],
    listRequests: async (requested) => {
      if (requested) assert.deepEqual(requested, scope);
      return [ours, anotherAgency, teammate];
    },
    listAcknowledgements: async () => [ours, anotherAgency, teammate],
    listProcessingRecords: governanceRead,
    listRetentionPolicies: governanceRead,
    listDeletionJobs: governanceRead,
    listIncidents: governanceRead,
    listAuditEvents: governanceRead,
  };
  const admin = await readPrivacyDashboard(source);
  assert.equal(admin.requests.length, 3);
  assert.deepEqual(admin.auditEvents, [42]);

  const rejectWideRead = () => assert.fail('Self service attempted a governance query');
  const vendor = await readPrivacyDashboard({
    ...source,
    listProcessingRecords: rejectWideRead,
    listRetentionPolicies: rejectWideRead,
    listDeletionJobs: rejectWideRead,
    listIncidents: rejectWideRead,
    listAuditEvents: rejectWideRead,
  }, scope);
  assert.deepEqual(vendor.notices.map(({ noticeId, publishedBy }) => ({ noticeId, publishedBy })),
    [{ noticeId: 'published', publishedBy: 'HireNest Privacy Desk' }]);
  assert.equal(vendor.acknowledgements.length, 1);
  assert.equal(vendor.requests.length, 1);
  assert.equal(vendor.requests[0].notes, '');
  assert.equal(vendor.requests[0].decision, null);
  assert.deepEqual(vendor.auditEvents, []);
  assert.deepEqual(vendor.incidents, []);
  assert.deepEqual(vendor.deletionJobs, []);
});

test('database migration closes direct reads and writes while preserving server access and records', async () => {
  const db = new PGlite();
  try {
    await db.exec('create role anon; create role authenticated; create role service_role bypassrls;');
    const schema = await readFile(new URL('../supabase/12_privacy_compliance.sql', import.meta.url), 'utf8');
    await db.exec(schema);
    const tables = [
      'privacy_notices', 'privacy_acknowledgements', 'data_processing_records', 'privacy_requests',
      'retention_policies', 'deletion_jobs', 'privacy_incidents', 'privacy_audit_events',
    ];
    for (const table of tables) {
      await db.exec(`grant all on public.${table} to anon, authenticated`);
    }
    await db.exec("insert into privacy_audit_events(event_id) values('preserved')");
    const migration = await readFile(new URL('../supabase/54_dpdp_server_only.sql', import.meta.url), 'utf8');
    await db.exec(migration);
    await db.exec(migration);

    for (const role of ['anon', 'authenticated']) {
      await db.exec(`set role ${role}`);
      for (const table of tables) {
        await assert.rejects(db.query(`select * from public.${table}`), /permission denied/);
        await assert.rejects(db.query(`delete from public.${table}`), /permission denied/);
      }
      await db.exec('reset role');
    }
    await db.exec('set role service_role');
    assert.deepEqual((await db.query('select event_id from public.privacy_audit_events')).rows, [{ event_id: 'preserved' }]);
    await db.exec("insert into public.privacy_audit_events(event_id) values('server-write')");
  } finally {
    await db.close();
  }
});
