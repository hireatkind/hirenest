import assert from 'node:assert/strict';
import { once } from 'node:events';
import { test } from 'node:test';
import { computeFineTunedCandidateMatch } from '../src/lib/matchingEngine.ts';

test('client fitment is generated for the exact shared submission with HQ scores and safe metadata', async () => {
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
      case '/rest/v1/candidate_matches':
        exactQueries++;
        assert.equal(url.searchParams.get('requirement_id'), 'eq.req');
        assert.equal(url.searchParams.get('candidate_id'), 'eq.candidate');
        return Response.json({ id: 'match', override_score: 67 });
      case '/rest/v1/submission_assessments':
        assert.doesNotMatch(url.searchParams.get('select'), /recruiter_notes|reviewed_by/);
        return Response.json({ recruiter_match_pct: 65 });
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
  } finally {
    if (server) await new Promise(resolve => server.close(resolve));
    globalThis.fetch = originalFetch;
    globalThis.setInterval = realInterval;
  }
});
