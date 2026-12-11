import assert from 'node:assert/strict';
import { test } from 'node:test';
import { evaluateRequirementAccess } from '../src/lib/enterpriseLifecycle.ts';

test('client mapping saves the owning organisation and refuses to move shared profiles', async () => {
  const originalFetch = globalThis.fetch;
  const calls = [];
  const org = 'mapout';
  let alreadyShared = false;
  const requirement = { id: 'role', client_org_id: 'unmapped', currency: 'INR|map=0:', status: 'open' };
  globalThis.fetch = async (input, init) => {
    const url = new URL(String(input), 'https://test.invalid');
    const method = init?.method || 'GET';
    calls.push({ url, method, body: init?.body && JSON.parse(init.body) });
    if (url.pathname.endsWith('/requirements')) {
      return Response.json(method === 'PATCH' ? { ...requirement, ...JSON.parse(init.body) } : requirement);
    }
    if (url.pathname.endsWith('/organizations')) return Response.json({ id: org });
    if (url.pathname.endsWith('/submissions')) return Response.json(alreadyShared ? [{ id: 'submission' }] : []);
    return Response.json({});
  };
  try {
    const { setRequirementClientMapping } = await import('../src/api/requirements.ts');
    const map = () => setRequirementClientMapping({ requirement, isClientMapped: true, mappedClientOrgId: org });
    const saved = await map();
    const write = calls.find(call => call.method === 'PATCH');
    assert.equal(write.body.client_org_id, org);
    assert.match(write.body.currency, /\|map=1:mapout/);
    assert.equal(write.url.searchParams.get('client_org_id'), 'eq.unmapped');
    const canView = (row, viewerOrgId) => evaluateRequirementAccess({ requirement: row, viewerRole: 'client_manager', viewerOrgId }).allowed;
    assert.equal(canView(saved, org), true);
    assert.equal(canView(saved, 'another-client'), false);
    assert.equal(canView({ ...saved, client_org_id: 'unmapped' }, org), false);

    alreadyShared = true;
    await assert.rejects(map(), /already has profiles shared/);
    assert.equal(calls.filter(call => call.method === 'PATCH').length, 1);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('client review scopes the database page to shared submissions for the selected requirement and organisation', async () => {
  const originalFetch = globalThis.fetch;
  let params;
  const requirement = { id: 'fabric', client_org_id: 'mapout', currency: 'INR|map=1:mapout', status: 'open' };
  const submission = { id: 'shared', stage: 'client_review', shared_with_client_at: '2026-12-10T15:53:13Z', requirements: requirement };
  globalThis.fetch = async input => {
    params = new URL(String(input), 'https://test.invalid').searchParams;
    return Response.json([
      submission,
      { ...submission, id: 'internal', shared_with_client_at: null },
      { ...submission, id: 'other-client', requirements: { ...requirement, client_org_id: 'another-client' } },
    ]);
  };
  try {
    const { fetchSubmissions } = await import('../src/api/submissions.ts');
    const result = await fetchSubmissions({ clientOrgId: 'mapout', requirementId: 'fabric', enforceClientGate: true });
    assert.deepEqual(result.data.map(row => row.id), ['shared']);
    assert.equal(params.get('requirements.client_org_id'), 'eq.mapout');
    assert.equal(params.get('shared_with_client_at'), 'not.is.null');
    assert.equal(params.get('requirement_id'), 'eq.fabric');
    assert.match(params.get('select'), /requirement_id!inner/);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('client review includes shared rejections, excludes internal rejections, and omits sourcing joins', async () => {
  const originalFetch = globalThis.fetch;
  const requirement = { id: 'fabric', client_org_id: 'mapout', currency: 'INR|map=1:mapout', status: 'open' };
  const rejected = { id: 'rejected', stage: 'rejected', is_valid: true, shared_with_client_at: '2026-12-10T15:53:13Z', requirements: requirement };
  let listQuery;
  globalThis.fetch = async input => {
    listQuery = new URL(String(input), 'https://test.invalid').searchParams;
    return Response.json([rejected, { ...rejected, id: 'internal', shared_with_client_at: null }]);
  };
  try {
    const { fetchSubmissions, fetchClientSubmissionStageCounts } = await import('../src/api/submissions.ts');
    const { data } = await fetchSubmissions({ clientOrgId: 'mapout', stage: 'rejected' });
    assert.deepEqual(data.map(row => row.id), ['rejected']);
    assert.doesNotMatch(listQuery.get('select'), /vendor_org|source_vendor|owner_vendor/);
    assert.deepEqual(await fetchClientSubmissionStageCounts('mapout'), { total: 1, counts: { rejected: 1 } });
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('client interview reads use the selected organisation before pagination, including in admin preview', async () => {
  const originalFetch = globalThis.fetch;
  let query;
  globalThis.fetch = async input => {
    query = new URL(String(input), 'https://test.invalid').searchParams;
    return Response.json([
      { id: 'unrelated', submissions: { shared_with_client_at: '2026-12-10T15:53:13Z',
        requirements: { id: 'other', client_org_id: 'elsewhere', currency: 'INR|map=1:elsewhere' } } },
    ]);
  };
  try {
    const { fetchInterviews } = await import('../src/api/interviews.ts');
    assert.deepEqual(await fetchInterviews({ clientOrgId: 'mapout' }), { data: [], count: 0 });
    assert.equal(query.get('submissions.requirements.client_org_id'), 'eq.mapout');
    assert.equal(query.get('submissions.shared_with_client_at'), 'not.is.null');
  } finally {
    globalThis.fetch = originalFetch;
  }
});
