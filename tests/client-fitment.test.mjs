import assert from 'node:assert/strict';
import { once } from 'node:events';
import { test } from 'node:test';
import { computeFineTunedCandidateMatch } from '../src/lib/matchingEngine.ts';

test('shared fitment, resume and FTE employment are scoped to the selected client submission', async () => {
  process.env.SKIP_SERVER_START = '1';
  process.env.VITE_SUPABASE_URL = 'https://supabase.test.invalid';
  process.env.VITE_SUPABASE_ANON_KEY = 'test-key';
  delete process.env.SUPABASE_SERVICE_ROLE_KEY;

  const requirement = { id: 'req', client_org_id: 'mapout', currency: 'INR|map=1:mapout', status: 'closed',
    employment_type: 'full_time', work_mode: 'remote', title: 'Fabric developer', location: 'India',
    description: 'Work with Microsoft Fabric and SQL.', skills: ['Microsoft Fabric', 'SQL'], min_experience: 3 };
  const candidate = { id: 'candidate', full_name: 'Test Candidate', current_title: 'Data Engineer', location: 'India',
    total_experience_years: 4, skills: ['SQL'], parsed_data: { resume_text: 'Built Microsoft Fabric pipelines.' },
    owner_vendor_org_id: 'vendor-confidential' };
  const submission = { id: 'submission', requirement_id: 'req', candidate_id: 'candidate',
    stage: 'rejected', is_valid: true, shared_with_client_at: '2026-12-11T05:30:00Z',
    requirements: requirement, candidates: candidate };
  const originalFetch = globalThis.fetch;
  const realInterval = globalThis.setInterval;
  let server;
  let shared = true;
  let exactQueries = 0;
  let signed = 0;
  let revoked = false;
  let auditEvents = 0;
  globalThis.setInterval = (...args) => realInterval(...args).unref();
  globalThis.fetch = (input, init) => {
    const url = new URL(input);
    if (url.hostname !== 'supabase.test.invalid') return originalFetch(input, init);
    const bearer = new Headers(init?.headers).get('authorization')?.slice(7);
    switch (url.pathname) {
      case '/auth/v1/user':
        return Response.json({ id: bearer });
      case '/rest/v1/profiles':
        return Response.json({ id: bearer, status: 'active',
          role: bearer === 'hq' ? 'admin' : 'client_manager', org_id: bearer === 'hq' ? 'hq-org' : 'mapout' });
      case '/rest/v1/submissions':
        assert.equal(url.searchParams.get('id'), 'eq.submission');
        assert.equal(url.searchParams.get('requirements.client_org_id'), 'eq.mapout');
        return Response.json(shared ? submission : { ...submission, shared_with_client_at: null });
      case '/rest/v1/candidate_employment':
        assert.equal(url.searchParams.get('candidate_id'), 'eq.candidate');
        assert.equal(url.searchParams.get('employment_type'), 'eq.FTE');
        assert.equal(bearer, 'test-service-key', 'only the approved client flow uses the service reader');
        assert.equal(url.searchParams.get('select'), 'current_company,current_ctc,expected_ctc,currency,notice_period,last_working_day');
        return Response.json({ current_company: 'Previous Company', current_ctc: 17, expected_ctc: 25,
          currency: 'INR', notice_period: 'serving', last_working_day: '2026-12-31' });
      case '/rest/v1/candidate_matches':
        exactQueries++;
        assert.equal(url.searchParams.get('requirement_id'), 'eq.req');
        assert.equal(url.searchParams.get('candidate_id'), 'eq.candidate');
        return Response.json({ id: 'match', override_score: 67 });
      case '/rest/v1/submission_assessments':
        assert.doesNotMatch(url.searchParams.get('select'), /recruiter_notes|reviewed_by/);
        return Response.json({ recruiter_match_pct: 65 });
      case '/rest/v1/privacy_acknowledgements':
        return Response.json(revoked ? { action: 'withdrawn' } : null);
      case '/rest/v1/privacy_audit_events':
        auditEvents++;
        assert.match(init.body, /resume_accessed/);
        return Response.json(null);
      case '/storage/v1/object/sign/resumes/candidate/approved.pdf':
        signed++;
        assert.equal(JSON.parse(init.body).expiresIn, 60);
        return Response.json({ signedURL: '/object/sign/resumes/candidate/approved.pdf?token=test-token' });
      default:
        throw new Error(`Unexpected upstream path ${url.pathname}`);
    }
  };
  try {
    const { getServerApp } = await import('../server.ts');
    server = (await getServerApp()).listen(0, '127.0.0.1');
    await once(server, 'listening');
    const base = `http://127.0.0.1:${server.address().port}/api/client/submissions/submission/fitment`;
    const load = (identity, org = 'mapout') => fetch(`${base}?clientOrgId=${org}`, {
      headers: { Authorization: `Bearer ${identity}` },
    });
    const expected = computeFineTunedCandidateMatch(requirement, candidate, { override_score: 67 });
    for (const identity of ['client', 'hq']) {
      const response = await load(identity);
      assert.equal(response.status, 200);
      const result = await response.json();
      assert.equal(result.match.computed_score, expected.computed_score);
      assert.equal(result.match.final_score, expected.final_score);
      assert.deepEqual(result.match.matched_skills, expected.matched_skills);
      assert.deepEqual(result.assessment, { recruiter_match_pct: 65 });
      assert.doesNotMatch(JSON.stringify(result), /vendor-confidential|parsed_data|resume_text/);
    }
    assert.equal((await load('client', 'other-client')).status, 403);
    shared = false;
    assert.equal((await load('client')).status, 404);
    assert.equal(exactQueries, 2);

    process.env.SUPABASE_SERVICE_ROLE_KEY = 'test-service-key';
    const employment = (org = 'mapout') => fetch(base.replace('/fitment', '/fte-employment') + `?clientOrgId=${org}`, {
      headers: { Authorization: 'Bearer client' },
    });
    assert.equal((await employment()).status, 404, 'unshared submission cannot expose employment details');
    assert.equal((await employment('other-client')).status, 403);
    shared = true;
    const details = await employment();
    assert.equal(details.status, 200);
    assert.deepEqual(await details.json(), { current_company: 'Previous Company', current_ctc: 17, expected_ctc: 25,
      currency: 'INR', notice_period: 'serving', last_working_day: '2026-12-31' });
    shared = false;
    const resume = (identity, org = 'mapout') => fetch(base.replace('/fitment', '/resume') + `?clientOrgId=${org}`, {
      headers: { Authorization: `Bearer ${identity}` },
    });
    candidate.resume_path = 'candidate/approved.pdf';
    assert.equal((await resume('client')).status, 404, 'unshared submission cannot sign its resume');
    shared = true;
    assert.equal((await resume('client', 'other-client')).status, 403);
    candidate.resume_path = 'different-candidate/approved.pdf';
    assert.equal((await resume('client')).status, 404);
    candidate.resume_path = null;
    const missing = await resume('hq');
    assert.equal(missing.status, 404);
    assert.match((await missing.json()).error, /No approved resume/);
    candidate.resume_path = 'candidate/approved.pdf';
    revoked = true;
    assert.equal((await resume('client')).status, 403);
    assert.equal(signed, 0);
    revoked = false;
    for (const identity of ['client', 'hq']) {
      const response = await resume(identity);
      assert.equal(response.status, 200);
      assert.equal(response.headers.get('cache-control'), 'private, no-store');
      assert.match((await response.json()).url, /download=Test-Candidate-Resume.pdf/);
    }
    assert.equal(signed, 2);
    assert.equal(auditEvents, 2);
  } finally {
    if (server) await new Promise(resolve => server.close(resolve));
    delete process.env.SUPABASE_SERVICE_ROLE_KEY;
    globalThis.fetch = originalFetch;
    globalThis.setInterval = realInterval;
  }
});
