import assert from 'node:assert/strict';
import { test } from 'node:test';
import { randomUUID } from 'node:crypto';

const vendorA = randomUUID();
const vendorB = randomUUID();
const clientA = randomUUID();
const submissionA = randomUUID();

test('interview queries scope rows and vendor feedback even with an HQ session', async () => {
  process.env.VITE_SUPABASE_URL = 'https://supabase.test.invalid';
  process.env.VITE_SUPABASE_ANON_KEY = 'test-anon-key';
  const originalFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async input => {
    const url = new URL(input);
    calls.push(url.searchParams);
    return Response.json([]);
  };

  try {
    const { fetchInterviews, fetchInterviewFeedbackList } = await import('../src/api/interviews.ts');
    await fetchInterviews({ vendorOrgId: vendorA, submissionId: submissionA });
    assert.match(calls[0].get('select'), /submissions:submission_id!inner/);
    assert.equal(calls[0].get('submissions.vendor_org_id'), `eq.${vendorA}`);
    assert.equal(calls[0].get('submission_id'), `eq.${submissionA}`);
    assert.equal(calls[0].get('interview_feedback.visible_to_vendor'), 'eq.true');

    await fetchInterviews({ clientOrgId: clientA });
    assert.match(calls[1].get('select'), /requirements:requirement_id!inner/);
    assert.equal(calls[1].get('submissions.requirements.client_org_id'), `eq.${clientA}`);
    assert.equal(calls[1].get('submissions.shared_with_client_at'), 'not.is.null');

    await fetchInterviewFeedbackList({ vendorOrgId: vendorB });
    assert.match(calls[2].get('select'), /interview_id!inner.*submission_id!inner/);
    assert.equal(calls[2].get('interviews.submissions.vendor_org_id'), `eq.${vendorB}`);
    assert.equal(calls[2].get('visible_to_vendor'), 'eq.true');

    assert.deepEqual(await fetchInterviews({ vendorOrgId: null }), { data: [], count: 0 });
    assert.deepEqual(await fetchInterviews({ clientOrgId: null }), { data: [], count: 0 });
    assert.equal(calls.length, 3);
  } finally {
    globalThis.fetch = originalFetch;
  }
});
