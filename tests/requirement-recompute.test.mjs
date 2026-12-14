import assert from 'node:assert/strict';
import { once } from 'node:events';
import { test } from 'node:test';
import { computeFineTunedCandidateMatch } from '../src/lib/matchingEngine.ts';

test('staff recompute saves bounded 4D match batches and preserves overrides', async () => {
  process.env.SKIP_SERVER_START = '1';
  process.env.VITE_SUPABASE_URL = 'https://supabase.test.invalid';
  process.env.VITE_SUPABASE_ANON_KEY = 'test-key';
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'test-service-key';
  const uuid = n => `00000000-0000-0000-0000-${String(n).padStart(12, '0')}`;
  const requirement = { id: uuid(30), title: 'Data Engineer', description: 'Build SQL data pipelines',
    status: 'open', currency: 'INR', skills: ['SQL'], min_experience: 3, location: 'Pune' };
  const candidates = Array.from({ length: 26 }, (_, index) => ({
    id: uuid(index + 1), current_title: 'Data Engineer', skills: ['SQL'],
    summary: 'Built SQL data pipelines.', total_experience_years: 5, location: 'Pune',
  }));
  const candidateBatches = [];
  const persisted = new Map([[uuid(1), { override_score: 92, override_reason: 'Recruiter assessment', evidence: { saved: true } }]]);
  let failWrite = false;
  const realFetch = globalThis.fetch;
  const realInterval = globalThis.setInterval;
  let server;
  globalThis.setInterval = (...args) => realInterval(...args).unref();
  globalThis.fetch = (input, init) => {
    const url = new URL(input);
    if (url.hostname !== 'supabase.test.invalid') return realFetch(input, init);
    const identity = new Headers(init?.headers).get('authorization')?.slice(7);
    if (url.pathname === '/auth/v1/user') return Response.json({ id: identity });
    if (url.pathname === '/rest/v1/profiles') return Response.json({
      id: identity, role: identity === 'staff' ? 'recruiter' : 'client_manager', status: 'active', org_id: uuid(31),
    });
    assert.equal(identity, 'test-service-key');

    switch (url.pathname) {
      case '/rest/v1/enterprise_records':
        return Response.json([{ collection: 'deletedRequirements', record_key: 'fixture', data: { isDeleted: false } }]);
      case '/rest/v1/requirements':
        assert.equal(url.searchParams.get('id'), `eq.${requirement.id}`);
        return Response.json(requirement);
      case '/rest/v1/candidates': {
        const cursor = url.searchParams.get('id')?.slice(3) ?? '';
        if (cursor) assert.equal(cursor, uuid(25));
        assert.equal(url.searchParams.get('limit'), '26');
        return Response.json(candidates.filter(candidate => candidate.id > cursor));
      }
      case '/rest/v1/candidate_matches': {
        if (init.method !== 'POST') {
          const ids = url.searchParams.get('candidate_id').slice(4, -1).split(',');
          return Response.json(ids.flatMap(id => persisted.has(id) ? [{ candidate_id: id, ...persisted.get(id) }] : []));
        }
        if (failWrite) return Response.json({ code: '57014', message: 'statement timeout' }, { status: 500 });
        assert.equal(url.searchParams.get('on_conflict'), 'requirement_id,candidate_id');
        const rows = JSON.parse(init.body);
        candidateBatches.push(rows.length);
        for (const row of rows) {
          const candidate = candidates.find(entry => entry.id === row.candidate_id);
          const expected = computeFineTunedCandidateMatch(requirement, candidate);
          assert.equal(row.computed_score, expected.computed_score);
          assert.equal(row.requirement_id, requirement.id);
          assert.equal(row.engine_version, 'v2.2-4d-weighted');
          assert.ok(!('override_score' in row));
          assert.ok(!('override_reason' in row));
          persisted.set(row.candidate_id, { ...persisted.get(row.candidate_id), ...row });
        }
        return new Response(null, { status: 204 });
      }
      default:
        throw new Error(`Unexpected path: ${url.pathname}`);
    }
  };

  try {
    const { getServerApp } = await import('../server.ts');
    server = (await getServerApp()).listen(0, '127.0.0.1');
    await once(server, 'listening');
    const endpoint = `http://127.0.0.1:${server.address().port}/api/admin/requirements/${requirement.id}/recompute-matches`;
    const run = (identity, after = null) => fetch(endpoint, {
      method: 'POST',
      headers: { Authorization: `Bearer ${identity}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ after }),
    });
    assert.equal((await run('client')).status, 403);
    assert.equal((await run('staff', 'malformed')).status, 400);
    requirement.status = 'closed';
    assert.equal((await run('staff')).status, 409);
    requirement.status = 'open';
    assert.deepEqual(candidateBatches, []);

    const first = await run('staff');
    assert.equal(first.status, 200);
    const { processed, next } = await first.json();
    assert.equal(processed, 25);
    assert.equal(next, uuid(25));
    const last = await run('staff', next);
    assert.equal(last.status, 200);
    const result = await last.json();
    assert.equal(result.processed, 1);
    assert.equal(result.next, null);
    assert.deepEqual(candidateBatches, [25, 1]);
    assert.equal(persisted.size, 26);
    assert.equal(persisted.get(uuid(1)).override_score, 92);
    assert.equal(persisted.get(uuid(1)).evidence.saved, true);

    failWrite = true;
    const timedOut = await run('staff');
    assert.equal(timedOut.status, 503);
    assert.match((await timedOut.json()).error, /batch timed out/);
  } finally {
    if (server) await new Promise(resolve => server.close(resolve));
    delete process.env.SUPABASE_SERVICE_ROLE_KEY;
    globalThis.fetch = realFetch;
    globalThis.setInterval = realInterval;
  }
});
