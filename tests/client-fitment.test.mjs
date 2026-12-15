import assert from 'node:assert/strict';
import { once } from 'node:events';
import { test } from 'node:test';
import { computeFineTunedCandidateMatch } from '../src/lib/matchingEngine.ts';

test('shared fitment and resume are scoped to the selected client submission', async () => {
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
  let partnerRole = 'vendor_admin';
  let exactQueries = 0;
  let signed = 0;
  let revoked = false;
  let auditEvents = 0;
  const revisions = {
    'candidate/v2.doc': { version_number: 2, review_status: 'accepted', file_name: 'v2.doc',
      storage_path: 'candidate/v2.doc', sha256: '2'.repeat(64),
      parsed_claims: { parseSource: 'document_text', current_title: 'Data Engineer', skills: ['SQL'], total_experience_years: 4 } },
    'candidate/v3.doc': { version_number: 3, review_status: 'pending', file_name: 'v3.doc',
      storage_path: 'candidate/v3.doc', sha256: '3'.repeat(64),
      parsed_claims: { parseSource: 'document_text', current_title: 'Data Engineer', skills: ['Microsoft Fabric'], total_experience_years: 5 } },
  };
  globalThis.setInterval = (...args) => realInterval(...args).unref();
  globalThis.fetch = (input, init) => {
    const url = new URL(input);
    if (url.hostname !== 'supabase.test.invalid') return originalFetch(input, init);
    const bearer = new Headers(init?.headers).get('authorization')?.slice(7);
    switch (url.pathname) {
      case '/auth/v1/user':
        return Response.json({ id: bearer });
      case '/rest/v1/rpc/get_partner_workspace_access':
        assert.equal(bearer,'partner');
        return Response.json({ active_role: partnerRole, primary_role: 'vendor_admin', secondary_role: 'client_manager' });
      case '/rest/v1/organizations':
        assert.equal(bearer,'partner');
        return Response.json({ id: 'mapout' });
      case '/rest/v1/profiles':
        if (bearer === 'partner') return Response.json({ id: bearer, status: 'active', role: 'vendor_admin',
          org_id: 'mapout', organizations: { type: 'vendor', strategic_partner_enabled: true } });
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
      case '/rest/v1/candidate_evidence_documents': {
        assert.equal(bearer, 'test-service-key');
        assert.equal(url.searchParams.get('candidate_id'), 'eq.candidate');
        assert.equal(url.searchParams.get('document_kind'), 'eq.resume');
        const path = url.searchParams.get('storage_path').slice(3);
        assert.equal(path, candidate.resume_path);
        return Response.json(revisions[path] ?? null);
      }
      case '/storage/v1/object/authenticated/resumes/candidate/v2.doc':
      case '/storage/v1/object/authenticated/resumes/candidate/v3.doc':
        return new Response('Synthetic resume');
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
    shared = true;
    assert.equal((await load('partner')).status, 403);
    partnerRole = 'client_manager';
    assert.equal((await load('partner')).status, 200);
    assert.equal((await load('partner', 'other-client')).status, 403);
    shared = false;

    process.env.SUPABASE_SERVICE_ROLE_KEY = 'test-service-key';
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

    candidate.resume_path = 'candidate/v2.doc';
    const v2 = await load('client');
    assert.equal(v2.status, 200);
    const approvedV2 = await v2.json();
    assert.equal(approvedV2.resumeVersion, 2);
    assert.deepEqual(approvedV2.match.matched_skills, ['SQL']);
    assert.deepEqual(approvedV2.match.unproven_skills, ['Microsoft Fabric']);
    assert.doesNotMatch(JSON.stringify(approvedV2), /storage_path|parsed_claims|Synthetic resume/);

    candidate.resume_path = 'candidate/v3.doc';
    assert.equal((await load('client')).status, 404);
    revisions['candidate/v3.doc'].review_status = 'accepted';
    const v3 = await load('client');
    assert.equal(v3.status, 200);
    const approvedV3 = await v3.json();
    assert.equal(approvedV3.resumeVersion, 3);
    assert.deepEqual(approvedV3.match.matched_skills, ['Microsoft Fabric']);
    assert.deepEqual(approvedV3.match.unproven_skills, ['SQL']);

  } finally {
    if (server) await new Promise(resolve => server.close(resolve));
    delete process.env.SUPABASE_SERVICE_ROLE_KEY;
    globalThis.fetch = originalFetch;
    globalThis.setInterval = realInterval;
  }
});
