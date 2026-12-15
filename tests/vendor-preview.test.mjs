import assert from 'node:assert/strict';
import { test } from 'node:test';

const previewOrg = 'preview-agency';
const otherOrg = 'other-agency';
const requirement = (id, category, model = 'contract', status = 'open') => ({
  id, title: `Role ${id}`, currency: `INR|cat=${category}`, employment_type: model,
  status, skills: [], client_org_id: 'client', created_at: '2026-12-08T00:00:00Z',
});

test('View as Vendor uses fresh approved preferences and active shares for lists and direct links', async () => {
  const originalFetch = globalThis.fetch;
  const scopedTitles = [requirement('it', 'it'), requirement('non-it', 'non_it'),
    requirement('fte', 'it', 'full_time'), requirement('unshared', 'it'),
    requirement('revoked', 'it'), requirement('draft', 'it', 'contract', 'draft')];
  let sectors = ['IT'];
  let caller = { role: 'admin', status: 'active', org_id: 'hq' };
  const queries = [];
  const response = (value) => Response.json(value);
  globalThis.fetch = async (input) => {
    const url = new URL(String(input), 'https://test.invalid');
    queries.push(url);
    if (url.pathname === '/api/requirements/governance-state') return response({});
    if (url.pathname === '/api/requirements/catalog') return response({ requirements: scopedTitles });
    const params = url.searchParams;
    if (url.pathname.endsWith('/profiles')) return response(caller);
    if (url.pathname.endsWith('/organizations')) {
      const approved = params.get('id') === `eq.${previewOrg}` ? sectors : ['Non-IT'];
      return response({ staffing_capabilities: approved, engagement_models: ['C2C'] });
    }
    if (url.pathname.endsWith('/requirements')) {
      let rows = scopedTitles;
      if (params.has('preview_share.vendor_org_id')) {
        assert.equal(params.get('preview_share.vendor_org_id'), `eq.${previewOrg}`);
        assert.equal(params.get('preview_share.revoked_at'), 'is.null');
        assert.match(params.get('select'), /requirement_vendor_shares!inner/);
        assert.match(params.get('status'), /open/);
        rows = rows.filter(row => !['unshared', 'revoked', 'draft'].includes(row.id));
      }
      if (params.has('id')) rows = rows.filter(row => params.get('id') === `eq.${row.id}`);
      return response(rows);
    }
    throw new Error(`Unexpected request ${url.pathname}`);
  };

  const { supabase } = await import('../src/lib/supabase.ts');
  const { fetchRequirements, fetchRequirementById, fetchCurrentVendorCapabilities } = await import('../src/api/requirements.ts');
  const originalGetSession = supabase.auth.getSession;
  const originalWindow = globalThis.window;
  try {
    supabase.auth.getSession = async () => ({ data: { session: { user: { id: 'signed-in-user' } } }, error: null });
    globalThis.window = { sessionStorage: { getItem: () => JSON.stringify({
      id: previewOrg, type: 'vendor', staffing_capabilities: ['IT', 'Non-IT'],
    }) } };

    assert.deepEqual((await fetchRequirements({ forVendor: true })).data.map(row => row.id), ['it']);
    assert.equal((await fetchRequirementById('it'))?.id, 'it');
    for (const id of ['non-it', 'fte', 'unshared', 'revoked', 'draft']) {
      assert.equal(await fetchRequirementById(id), null);
    }
    assert.equal(queries.some(url => url.pathname === '/api/requirements/catalog'), false);

    sectors = ['Non-IT'];
    assert.deepEqual((await fetchRequirements({ forVendor: true })).data.map(row => row.id), ['non-it']);

    caller = { role: 'vendor_admin', status: 'active', org_id: otherOrg };
    const scope = await fetchCurrentVendorCapabilities(true);
    assert.equal(scope.previewOrgId, undefined);
    assert.equal(queries.at(-1).searchParams.get('id'), `eq.${otherOrg}`);
  } finally {
    globalThis.fetch = originalFetch;
    globalThis.window = originalWindow;
    supabase.auth.getSession = originalGetSession;
  }
});

test('publishing and syncing share only with approved agencies and never write membership', async () => {
  const originalFetch = globalThis.fetch;
  const calls = [];
  const req = requirement('shared', 'it');
  globalThis.fetch = async (input, init) => {
    const url = new URL(String(input), 'https://test.invalid');
    const method = init?.method || 'GET';
    calls.push({ url, method, body: init?.body && JSON.parse(init.body) });
    if (url.pathname.endsWith('/organizations')) {
      return Response.json([{ id: 'approved-agency' }]);
    }
    if (url.pathname.endsWith('/requirements')) {
      return Response.json(url.searchParams.has('id') ? req : [req]);
    }
    return Response.json(null);
  };
  try {
    const { publishAndShareRequirementWithAllVendors, syncAllOpenRequirementsWithVendors } =
      await import('../src/api/requirements.ts');
    await publishAndShareRequirementWithAllVendors({ requirementId: req.id });
    await syncAllOpenRequirementsWithVendors();

    const orgReads = calls.filter(({ url }) => url.pathname.endsWith('/organizations'));
    assert.equal(orgReads.length, 2);
    for (const { url, method } of orgReads) {
      assert.equal(method, 'GET');
      assert.equal(url.searchParams.get('status'), 'eq.approved');
      assert.equal(url.searchParams.get('type'), 'eq.vendor');
    }
    const shares = calls.filter(({ url }) => url.pathname.endsWith('/share_requirement_with_vendors'));
    assert.equal(shares.length, 2);
    for (const { body } of shares) assert.deepEqual(body.p_vendor_org_ids, ['approved-agency']);
    assert.equal(calls.some(({ url }) => /\/(profiles|admin_assign_user)$/.test(url.pathname)), false);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('vendor requirements use direct results or an authenticated fallback and surface a double failure', async () => {
  const originalFetch = globalThis.fetch;
  const row = requirement('shared-it', 'it');
  let directFails = false;
  let catalogFails = false;
  let catalogCalls = 0;
  globalThis.fetch = async (input, init) => {
    const url = new URL(String(input), 'https://test.invalid');
    if (url.pathname === '/api/requirements/governance-state') return Response.json({});
    if (url.pathname === '/api/requirements/catalog') {
      catalogCalls++;
      assert.equal(new Headers(init.headers).get('Authorization'), 'Bearer test-session');
      return catalogFails ? Response.json({}, { status: 503 }) : Response.json({ requirements: [row] });
    }
    if (url.pathname.endsWith('/profiles')) {
      return Response.json({ role: 'client_manager', status: 'active', org_id: otherOrg });
    }
    if (url.pathname.endsWith('/organizations')) {
      return Response.json({ staffing_capabilities: ['IT'], engagement_models: ['C2C'] });
    }
    if (url.pathname.endsWith('/requirements')) {
      assert.ok(init.signal);
      return directFails ? Response.json({ message: 'Direct query failed' }, { status: 503 }) : Response.json([row]);
    }
    throw new Error(`Unexpected request ${url.pathname}`);
  };

  const { supabase } = await import('../src/lib/supabase.ts');
  const { fetchRequirements } = await import('../src/api/requirements.ts');
  const originalGetSession = supabase.auth.getSession;
  try {
    supabase.auth.getSession = async () => ({ data: { session: {
      user: { id: 'partner-vendor-user' }, access_token: 'test-session',
    } }, error: null });
    assert.deepEqual((await fetchRequirements({ forVendor: true })).data, [row]);
    assert.equal(catalogCalls, 0);

    directFails = true;
    assert.deepEqual((await fetchRequirements({ forVendor: true })).data, [row]);
    assert.equal(catalogCalls, 1);

    catalogFails = true;
    await assert.rejects(fetchRequirements({ forVendor: true }), /Could not load requirements/);
  } finally {
    supabase.auth.getSession = originalGetSession;
    globalThis.fetch = originalFetch;
  }
});
