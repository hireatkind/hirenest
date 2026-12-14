import assert from 'node:assert/strict';
import { test } from 'node:test';
import { dueVendorReminders } from '../vendorSlaReminders.ts';
import { suggestJobSkillsOffline } from '../src/lib/jobSkillSuggestions.ts';

test('vendor reminders use the share deadline, switch to the final window and stop on expiry', () => {
  const minutes = value => value * 60_000;
  const sla = minutes(240);
  assert.deepEqual(dueVendorReminders(minutes(121), sla, 0), []);
  assert.deepEqual(dueVendorReminders(minutes(120), sla, 0), ['two_hours']);
  assert.deepEqual(dueVendorReminders(minutes(30), sla, 0), ['thirty_minutes']);
  assert.deepEqual(dueVendorReminders(minutes(0), sla, 0), []);
  assert.deepEqual(dueVendorReminders(minutes(50), minutes(60), 0), []);
  assert.deepEqual(dueVendorReminders(minutes(160), sla, 1), ['one_profile']);
  assert.deepEqual(dueVendorReminders(minutes(29), sla, 2), []);
});

test('offline skill suggestions depend on the job and omit unrelated default technologies', () => {
  const oracle = suggestJobSkillsOffline('Oracle EBS HRMS Taleo Consultant', 'Configure Taleo workflows and Oracle HR modules.');
  assert.ok(oracle.includes('Oracle E-Business Suite'));
  assert.ok(oracle.includes('Oracle Taleo'));
  assert.ok(oracle.includes('HRMS'));
  assert.ok(!oracle.includes('Python'));
  assert.ok(!oracle.includes('TypeScript'));

  const recruitment = suggestJobSkillsOffline('Talent Acquisition Specialist', 'Source candidates and conduct structured interviews.');
  assert.ok(recruitment.length);
  assert.notDeepEqual(recruitment, oracle);
  assert.ok(!recruitment.includes('Oracle Taleo'));
  assert.deepEqual(suggestJobSkillsOffline('', ''), []);
});

test('manual vendor reminder records successful delivery and ignores a duplicate request', async () => {
  const { createClient } = await import('@supabase/supabase-js');
  const { sendManualVendorSlaReminder } = await import('../vendorSlaReminders.ts');
  const restoreFetch = globalThis.fetch;
  const mailEnv = ['RESEND_API_KEY', 'SMTP_HOST', 'SMTP_USER', 'SMTP_PASS', 'SMTP_PASSWORD'];
  const saved = Object.fromEntries(mailEnv.map(key => [key, process.env[key]]));
  process.env.RESEND_API_KEY = 'synthetic-token';
  for (const key of mailEnv.slice(1)) delete process.env[key];

  const share = {
    id: 'share', requirement_id: 'req', vendor_org_id: 'vendor',
    shared_at: new Date(Date.now() - 60_000).toISOString(),
    acknowledged_at: new Date().toISOString(), due_at: new Date(Date.now() + 60 * 60_000).toISOString(),
    revoked_at: null, requirements: { title: 'Data Engineer', status: 'open' },
    organizations: { name: 'Vendor', status: 'approved' },
  };
  let deliveryCalls = 0;
  let log;
  globalThis.fetch = async (input, init) => {
    const url = new URL(input);
    const method = init?.method ?? 'GET';
    if (url.hostname === 'api.resend.com') {
      deliveryCalls++;
      const message = JSON.parse(init.body);
      assert.deepEqual(message.to, ['test-vendor@example.test']);
      assert.match(message.html, /received one profile/);
      return Response.json({ id: 'test-delivery' });
    }
    assert.equal(url.hostname, 'supabase.example.test');
    switch (url.pathname) {
      case '/rest/v1/requirement_vendor_shares':
        assert.equal(url.searchParams.get('id'), 'eq.share');
        return Response.json(share);
      case '/rest/v1/submissions':
        assert.equal(url.searchParams.get('requirement_id'), 'eq.req');
        assert.equal(url.searchParams.get('vendor_org_id'), 'eq.vendor');
        return new Response(null, { headers: { 'content-range': '0-0/1' } });
      case '/rest/v1/rpc/vendor_reminder_recipient':
        assert.deepEqual(JSON.parse(init.body), { p_share_id: 'share' });
        return Response.json('test-vendor@example.test');
      case '/rest/v1/alert_log':
        if (method === 'POST') {
          if (log) return Response.json({ code: '23505', message: 'duplicate' }, { status: 409 });
          log = JSON.parse(init.body);
        } else if (method === 'PATCH') {
          Object.assign(log, JSON.parse(init.body));
        } else {
          throw new Error(`Unexpected log method ${method}`);
        }
        return new Response(null, { status: 204 });
      default:
        throw new Error(`Unexpected path ${url.pathname}`);
    }
  };
  try {
    const db = createClient('https://supabase.example.test', 'synthetic-key', { auth: { persistSession: false } });
    const result = await sendManualVendorSlaReminder(db, 'share', 'hq', 'request');
    assert.equal(result.sent, true);
    assert.equal(log.sent_at, result.sentAt);
    assert.equal(log.triggered_by, 'hq');
    assert.equal(log.included_profile_follow_up, true);
    assert.equal((await sendManualVendorSlaReminder(db, 'share', 'hq', 'request')).sent, false);
    share.revoked_at = new Date().toISOString();
    assert.equal((await sendManualVendorSlaReminder(db, 'share', 'hq', 'other-request')).sent, false);
    assert.equal(deliveryCalls, 1);
  } finally {
    globalThis.fetch = restoreFetch;
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});
