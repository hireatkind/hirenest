import assert from 'node:assert/strict';
import { test } from 'node:test';
import { randomUUID } from 'node:crypto';
import type { Express, Request, RequestHandler, Response } from 'express';
import { registerBuddyPilot } from '../buddyRoutes';

test('Buddy pilot checks scope, versions, evidence and replay', async () => {
  const handlers = new Map<string, RequestHandler>();
  const app = {
    get: (path: string, handler: RequestHandler) => handlers.set('GET ' + path, handler),
    post: (path: string, handler: RequestHandler) => handlers.set('POST ' + path, handler),
  } as unknown as Express;
  const id = randomUUID();
  const record = {
    id, revision: '2026-01-01', title: 'Backend Engineer', description: 'Build APIs with the platform team.',
  };
  let calls = 0;
  let invalidCitation = false;
  let useFallback = false;
  let changeDuringRun = false;
  let evidenceKeys: string[] = [];
  registerBuddyPilot(app, {
    authenticate: async req => {
      const userId = req.get('X-Test-Actor');
      if (!userId) return null;
      return { userId, orgId: userId === 'other-org' ? 'org-2' : 'org-1',
        role: userId === 'vendor' ? 'vendor_recruiter' : 'recruiter' };
    },
    resolveRequirement: async (req, requestedId) =>
      requestedId === id && req.get('X-Test-Actor') !== 'other-org' ? { ...record } : null,
    execute: async (_actor, _skill, fields) => {
      calls++;
      evidenceKeys = Object.keys(fields);
      if (changeDuringRun) record.revision = '2026-01-03';
      return useFallback ? { source: 'template', reason: 'provider_timeout' } : {
        source: 'provider', model: 'actual-test-model',
        output: {
          findings: [{ field: 'description', quote: invalidCitation ? 'Fabricated quote' : 'Build APIs',
            observation: 'Clarify the API scope.' }],
          questions: ['Who owns the roadmap?'],
        },
      };
    },
  });
  const root = '/api/buddy';
  function fetch(path: string, options: RequestInit = {}) {
    const url = new URL(path, 'http://buddy.test');
    const runId = /^\/api\/buddy\/runs\/([^/]+)$/.exec(url.pathname)?.[1];
    const routePath = runId ? root + '/runs/:runId' : url.pathname;
    const handler = handlers.get((options.method || 'GET') + ' ' + routePath);
    if (!handler) return Promise.resolve({ status: 404, json: async () => ({}) });
    const req = {
      body: typeof options.body === 'string' ? JSON.parse(options.body) : undefined,
      get: (name: string) => new Headers(options.headers).get(name),
      params: { runId },
      query: Object.fromEntries(url.searchParams),
    } as unknown as Request;
    return new Promise<{ status: number; json: () => Promise<any> }>((resolve, reject) => {
      let status = 200;
      const res = {
        set: () => res,
        status: (code: number) => { status = code; return res; },
        json: (body: unknown) => { resolve({ status, json: async () => body }); return res; },
      } as unknown as Response;
      handler(req, res, reject);
    });
  }
  const payload = { skillId: 'requirement.review_jd', record: { id, type: 'requirement' }, inputs: {} };
  const run = (body = payload, key = randomUUID(), user = 'recruiter') => fetch(root + '/runs', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Idempotency-Key': key, 'X-Test-Actor': user },
    body: JSON.stringify(body),
  });
  const headers = { 'X-Test-Actor': 'recruiter' };

  assert.equal((await fetch(root + '/skills')).status, 403);
  const manifest = await (await fetch(root + '/skills', { headers })).json();
  assert.equal(manifest.skills[0].version, 1);
  assert.equal(manifest.skills[0].approval, 'read_only');
  assert.equal(manifest.skills.filter((skill: { approval: string }) => skill.approval === 'draft_only').length, 2);
  assert.equal(manifest.skills[0].instructions, undefined);
  assert.equal((await run(payload, randomUUID(), 'vendor')).status, 404);
  assert.equal((await run(payload, randomUUID(), 'other-org')).status, 404);
  assert.equal((await run({ ...payload, inputs: { extra: true } } as typeof payload)).status, 422);
  assert.equal(calls, 0);

  const key = randomUUID();
  const first = await run(payload, key);
  assert.equal(first.status, 201);
  const result = await first.json();
  assert.equal(result.output.findings[0].quote, 'Build APIs');
  assert.equal(result.execution.model, 'actual-test-model');
  const replay = await run(payload, key);
  assert.equal(replay.status, 200);
  assert.equal((await replay.json()).runId, result.runId);
  assert.equal(calls, 1);
  for (const actor of ['other-org', 'other-recruiter', 'vendor']) {
    assert.equal((await fetch(root + '/runs/' + result.runId, { headers: { 'X-Test-Actor': actor } })).status, 404);
  }
  const history = await (await fetch(root + '/runs?requirementId=' + id, { headers })).json();
  assert.equal(history.runs[0].runId, result.runId);
  assert.equal(history.runs[0].output, undefined);
  assert.equal((await fetch(root + '/runs/' + result.runId + '/apply', { method: 'POST', headers })).status, 404);

  record.revision = '2026-01-02';
  assert.equal((await fetch(root + '/runs/' + result.runId, { headers })).status, 409);
  assert.equal((await run(payload, key)).status, 409);
  invalidCitation = true;
  assert.equal((await run()).status, 502);
  invalidCitation = false;
  useFallback = true;
  const fallback = await (await run()).json();
  assert.equal(fallback.execution.source, 'template');
  assert.equal(fallback.execution.model, null);
  const jdDraft = await (await run({ ...payload, skillId: 'requirement.draft_jd' })).json();
  assert.equal(jdDraft.approval, 'draft_only');
  assert.equal(jdDraft.output.draft.body, record.description);
  const message = { ...payload, skillId: 'communication.draft_requirement_message' };
  assert.equal((await run(message)).status, 422);
  assert.equal((await run({ ...message, inputs: { audience: 'staff' } })).status, 422);
  const messageKey = randomUUID();
  const vendorMessage = { ...message, inputs: { audience: 'vendor' } };
  const draftResponse = await run(vendorMessage, messageKey);
  assert.equal(draftResponse.status, 201);
  assert.deepEqual(evidenceKeys, ['title']);
  const draft = await draftResponse.json();
  assert.equal(draft.approval, 'draft_only');
  assert.match(draft.output.draft.body, /availability to support sourcing/);
  assert.equal((await run({ ...message, inputs: { audience: 'client' } }, messageKey)).status, 409);
  assert.equal((await fetch(root + '/runs/' + draft.runId + '/apply', { method: 'POST', headers })).status, 404);
  changeDuringRun = true;
  assert.equal((await run()).status, 409);
});
