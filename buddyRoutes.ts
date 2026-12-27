import { createHash, randomUUID } from 'node:crypto';
import type { Express, Request, Response } from 'express';
import { z } from 'zod';
import { buddySkills, type BuddyRunResult } from './src/lib/buddySkills';

type Skill = typeof buddySkills[number];
type Source = { id: string; revision: string; title: string; description: string };
type Evidence = Partial<Pick<Source, 'title' | 'description'>>;
type Actor = { userId: string; orgId: string; role: string };
type Dependencies = {
  authenticate: (request: Request) => Promise<Actor | null>;
  resolveRequirement: (request: Request, id: string) => Promise<Source | null>;
  execute: (actor: Actor, skill: Skill, fields: Evidence, inputs: object) => Promise<
    | { source: 'provider'; model: string; output: unknown }
    | { source: 'template'; reason: string }
    | { source: 'limited' }
  >;
};
type Run = BuddyRunResult & {
  actor: Actor;
  source: { id: string; revision: string; fields: Skill['sourceFields'] };
  requestHash: string;
  idempotencyKey: string;
  audit: { event: 'started' | 'succeeded' | 'failed'; at: string }[];
};

const runRequest = z.strictObject({
  skillId: z.string().min(1).max(100),
  record: z.strictObject({ type: z.literal('requirement'), id: z.uuid() }),
  inputs: z.unknown().optional(),
});
const MAX_RUNS = 500;
const RETENTION_MS = 24 * 60 * 60 * 1000;

function canRun(actor: Actor, skill: Skill) {
  return skill.roles.some(role => role === actor.role);
}

function visibleRun(run: Run): BuddyRunResult {
  const { runId, skillId, version, status, approval, createdAt, execution, output } = run;
  return { runId, skillId, version, status, approval, createdAt, execution, output };
}

function pilotRoute(handler: (req: Request, res: Response) => Promise<void>) {
  return (req: Request, res: Response) => {
    void handler(req, res).catch(() => {
      if (!res.headersSent) res.status(503).json({ error: 'Buddy could not complete this request.' });
    });
  };
}

export function registerBuddyPilot(app: Express, dependencies: Dependencies) {
  const runs = new Map<string, Run>();

  async function getActor(req: Request, res: Response) {
    res.set('Cache-Control', 'no-store');
    const actor = await dependencies.authenticate(req);
    if (!actor) res.status(403).json({ error: 'Internal Buddy pilot access is required.' });
    return actor;
  }

  function scopedRuns(actor: Actor) {
    const cutoff = Date.now() - RETENTION_MS;
    for (const [id, run] of runs) {
      if (run.status !== 'running' && Date.parse(run.createdAt) < cutoff) runs.delete(id);
    }
    return [...runs.values()].filter(run => run.actor.orgId === actor.orgId && run.actor.userId === actor.userId &&
      buddySkills.some(skill => skill.id === run.skillId && canRun(actor, skill)));
  }

  app.get('/api/buddy/skills', pilotRoute(async (req, res) => {
    const actor = await getActor(req, res);
    if (!actor) return;
    res.json({ skills: buddySkills.filter(skill => canRun(actor, skill)).map(skill => ({
      id: skill.id, version: skill.version, name: skill.name, description: skill.description,
      centre: skill.centre, recordType: skill.recordType, workspace: skill.workspace,
      inputSchema: z.toJSONSchema(skill.input), outputSchema: z.toJSONSchema(skill.output),
      approval: skill.approval,
    })) });
  }));

  app.post('/api/buddy/runs', pilotRoute(async (req, res) => {
    const actor = await getActor(req, res);
    if (!actor) return;
    const request = runRequest.safeParse(req.body);
    const key = z.uuid().safeParse(req.get('Idempotency-Key'));
    if (!request.success || !key.success) {
      res.status(422).json({ error: 'Select a skill and requirement and supply a valid request key.' });
      return;
    }
    const { skillId, record, inputs } = request.data;
    const skill = buddySkills.find(entry => entry.id === skillId && canRun(actor, entry));
    if (!skill) { res.status(404).json({ error: 'Skill unavailable.' }); return; }
    const validatedInputs = skill.input.safeParse(inputs ?? {});
    if (!validatedInputs.success) {
      res.status(422).json({ error: 'The inputs do not match this skill.' });
      return;
    }
    const source = await dependencies.resolveRequirement(req, record.id);
    if (!source) { res.status(404).json({ error: 'Requirement unavailable.' }); return; }

    const requestHash = createHash('sha256')
      .update(JSON.stringify({ skillId, record, inputs: validatedInputs.data })).digest('hex');
    const existing = scopedRuns(actor).find(run => run.idempotencyKey === key.data);
    if (existing) {
      if (existing.requestHash !== requestHash || existing.source.revision !== source.revision) {
        res.status(409).json({ error: 'The request or requirement changed. Start a new review.' });
        return;
      }
      res.status(existing.status === 'running' ? 202 : 200).json(visibleRun(existing));
      return;
    }
    if (runs.size >= MAX_RUNS) {
      res.status(503).json({ error: 'The development pilot history is full. Try later.' });
      return;
    }
    const createdAt = new Date().toISOString();
    const run: Run = {
      runId: randomUUID(), status: 'running', skillId, version: skill.version, approval: skill.approval,
      actor, requestHash, idempotencyKey: key.data, createdAt,
      source: { id: source.id, revision: source.revision, fields: skill.sourceFields },
      audit: [{ event: 'started', at: createdAt }],
    };
    runs.set(run.runId, run);
    const started = Date.now();
    try {
      const fields: Evidence = Object.fromEntries(skill.sourceFields.map(field => [field, source[field]]));
      const execution = await dependencies.execute(actor, skill, fields, validatedInputs.data);
      if (execution.source === 'limited') {
        runs.delete(run.runId);
        res.status(429).json({ error: 'Buddy review limit reached. Try again later.' });
        return;
      }
      run.execution = {
        source: execution.source, model: execution.source === 'provider' ? execution.model : null,
        reason: execution.source === 'template' ? execution.reason : null, latencyMs: Date.now() - started,
      };
      const draft = execution.source === 'provider' ? execution.output : skill.fallback(fields, validatedInputs.data);
      const output = skill.output.parse(draft);
      if (output.findings.some(finding => !fields[finding.field]?.includes(finding.quote))) {
        throw new Error('UNVERIFIED_CITATION');
      }
      // Recheck access and source revision before disclosing the generated result.
      const currentActor = await dependencies.authenticate(req);
      const current = currentActor?.orgId === actor.orgId && currentActor.userId === actor.userId &&
        canRun(currentActor, skill) ? await dependencies.resolveRequirement(req, record.id) : null;
      if (!current || current.revision !== run.source.revision) {
        run.status = 'failed';
        run.audit.push({ event: 'failed', at: new Date().toISOString() });
        res.status(current ? 409 : 404).json({ error: 'The requirement changed or is no longer available.' });
        return;
      }
      run.output = output;
      run.status = 'succeeded';
      run.audit.push({ event: 'succeeded', at: new Date().toISOString() });
      res.status(201).json(visibleRun(run));
    } catch {
      run.status = 'failed';
      run.audit.push({ event: 'failed', at: new Date().toISOString() });
      res.status(502).json({ error: 'Buddy could not produce a verified review.' });
    }
  }));

  app.get('/api/buddy/runs/:runId', pilotRoute(async (req, res) => {
    const actor = await getActor(req, res);
    if (!actor) return;
    const run = scopedRuns(actor).find(entry => entry.runId === req.params.runId);
    const source = run && await dependencies.resolveRequirement(req, run.source.id);
    if (!run || !source) { res.status(404).json({ error: 'Review unavailable.' }); return; }
    if (source.revision !== run.source.revision) {
      res.status(409).json({ error: 'The requirement changed. Start a new review.' });
      return;
    }
    res.json(visibleRun(run));
  }));

  app.get('/api/buddy/runs', pilotRoute(async (req, res) => {
    const actor = await getActor(req, res);
    if (!actor) return;
    const id = z.uuid().safeParse(req.query.requirementId);
    if (!id.success) { res.status(422).json({ error: 'Select a requirement.' }); return; }
    const source = await dependencies.resolveRequirement(req, id.data);
    if (!source) { res.status(404).json({ error: 'Requirement unavailable.' }); return; }
    const history = scopedRuns(actor).filter(run => run.source.id === source.id && run.source.revision === source.revision)
      .reverse().slice(0, 20)
      .map(({ runId, skillId, version, status, approval, createdAt }) =>
        ({ runId, skillId, version, status, approval, createdAt }));
    res.json({ runs: history });
  }));
}
