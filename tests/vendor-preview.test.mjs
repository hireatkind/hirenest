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
