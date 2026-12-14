import assert from 'node:assert/strict';
import { test } from 'node:test';
import { build } from 'esbuild';
import { mkdir, unlink } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import path from 'node:path';

const output = path.resolve('node_modules/.cache/vendor-submission-requirements-test.mjs');
await mkdir(path.dirname(output), { recursive: true });
await build({
  stdin: {
    contents: "export { fetchVendorSubmissionRequirements } from './src/api/requirements';",
    resolveDir: process.cwd(),
    loader: 'ts',
  },
  outfile: output,
  bundle: true,
  platform: 'node',
  format: 'esm',
  packages: 'external',
  plugins: [{
    name: 'test-supabase',
    setup(builder) {
      builder.onResolve({ filter: /\/lib\/supabase$/ }, () => ({ path: 'supabase', namespace: 'test' }));
      builder.onLoad({ filter: /.*/, namespace: 'test' }, () => ({
        contents: `
          import { createClient } from '@supabase/supabase-js';
          export const supabase = createClient('https://example.invalid', 'test-key', {
            auth: { persistSession: false, autoRefreshToken: false },
            global: { fetch: (...args) => globalThis.fetch(...args) }
          });
        `,
        resolveDir: process.cwd(),
      }));
    },
  }],
});
const { fetchVendorSubmissionRequirements } = await import(pathToFileURL(output));
await unlink(output);

test('the picker searches and pages open vendor shares in a single bounded query', async (t) => {
  const rows = Array.from({ length: 21 }, (_, index) => ({
    id: `role-${index}`,
    title: 'Data Engineer',
    currency: 'INR',
  }));
  const request = t.mock.method(globalThis, 'fetch', async (url) => {
    const endpoint = new URL(url);
    assert.equal(endpoint.pathname, '/rest/v1/requirements');
    assert.match(endpoint.searchParams.get('select'), /requirement_vendor_shares!inner/);
    assert.equal(endpoint.searchParams.get('requirement_vendor_shares.vendor_org_id'), 'eq.vendor-1');
    assert.equal(endpoint.searchParams.get('requirement_vendor_shares.revoked_at'), 'is.null');
    assert.equal(endpoint.searchParams.get('status'), 'eq.open');
    assert.equal(endpoint.searchParams.get('currency'), 'not.like.%|del=1%');
    assert.equal(endpoint.searchParams.get('title'), 'ilike.%Data Engineer%');
    assert.equal(endpoint.searchParams.get('offset'), '40');
    assert.equal(endpoint.searchParams.get('limit'), '21');
    return Response.json(rows);
  });
  const result = await fetchVendorSubmissionRequirements({
    vendorOrgId: 'vendor-1',
    search: 'Data Engineer',
    page: 3,
  });
  assert.equal(request.mock.callCount(), 1);
  assert.equal(result.data.length, 20);
  assert.equal(result.hasNextPage, true);
});

test('the published picker retains the vendor share scope', async (t) => {
  const request = t.mock.method(globalThis, 'fetch', async (url) => {
    const endpoint = new URL(url);
    assert.equal(endpoint.pathname, '/rest/v1/requirements');
    assert.equal(endpoint.searchParams.get('is_public'), 'eq.true');
    assert.equal(endpoint.searchParams.get('requirement_vendor_shares.vendor_org_id'), 'eq.vendor-1');
    assert.equal(endpoint.searchParams.get('title'), 'ilike.%Developer%');
    assert.equal(endpoint.searchParams.get('offset'), '20');
    assert.equal(endpoint.searchParams.get('limit'), '21');
    return Response.json([{ id: 'visible', currency: 'INR' }]);
  });
  const result = await fetchVendorSubmissionRequirements({
    vendorOrgId: 'vendor-1',
    search: 'Developer',
    page: 2,
    published: true,
  });
  assert.equal(request.mock.callCount(), 1);
  assert.deepEqual(result, { data: [{ id: 'visible', currency: 'INR' }], hasNextPage: false });
});
