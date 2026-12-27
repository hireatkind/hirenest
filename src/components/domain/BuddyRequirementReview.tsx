import { useMutation, useQuery } from '@tanstack/react-query';
import { supabase } from '../../lib/supabase';
import type { BuddyRunResult } from '../../lib/buddySkills';
import { Button } from '../ui/kit';

async function request<T>(url: string, workspaceId: string, options: RequestInit = {}): Promise<T> {
  const { data } = await supabase.auth.getSession();
  if (!data.session) throw new Error('Sign in to use Buddy.');
  const res = await fetch(url, {
    ...options,
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${data.session.access_token}`,
      'X-HireNest-Buddy-Workspace': workspaceId,
      ...options.headers,
    },
  });
  if (!res.ok) {
    const body = await res.json().catch(() => null);
    throw new Error(typeof body?.error === 'string' ? body.error : 'Buddy is unavailable.');
  }
  return res.json() as Promise<T>;
}

export function BuddyRequirementReview({ workspaceId, userId, requirementId }: {
  workspaceId: string; userId: string; requirementId: string;
}) {
  const skills = useQuery({
    queryKey: ['buddy-skills', workspaceId, userId],
    queryFn: ({ signal }) => request<{ skills: { id: string; name: string; recordType: string }[] }>(
      '/api/buddy/skills', workspaceId, { signal },
    ),
    retry: false,
    gcTime: 0,
  });
  const skill = skills.data?.skills.find(entry => entry.id === 'requirement.review_jd' && entry.recordType === 'requirement');
  const history = useQuery({
    queryKey: ['buddy-review-history', workspaceId, userId, requirementId],
    queryFn: ({ signal }) => request<{ runs: BuddyRunResult[] }>(
      `/api/buddy/runs?requirementId=${encodeURIComponent(requirementId)}`, workspaceId, { signal },
    ),
    enabled: Boolean(skill),
    retry: false,
    gcTime: 0,
  });
  const review = useMutation({
    mutationFn: (runId?: string) => runId
      ? request<BuddyRunResult>(`/api/buddy/runs/${encodeURIComponent(runId)}`, workspaceId)
      : request<BuddyRunResult>('/api/buddy/runs', workspaceId, {
        method: 'POST',
        headers: { 'Idempotency-Key': crypto.randomUUID() },
        body: JSON.stringify({ skillId: skill?.id, record: { type: 'requirement', id: requirementId }, inputs: {} }),
      }),
    onSettled: () => { void history.refetch(); },
    gcTime: 0,
  });
  if (!skill) return null;

  const result = review.data;
  return (
    <section className="space-y-2 rounded-lg border border-[var(--border)] p-3 text-sm">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="font-medium">Current requirement</span>
        <Button size="sm" disabled={review.isPending} onClick={() => review.mutate(undefined)}>{skill.name}</Button>
      </div>
      {review.isPending && <p role="status">Loading review…</p>}
      {review.error && <p role="alert">{review.error.message}</p>}
      {result?.status === 'failed' && <p role="alert">This review could not be completed.</p>}
      {result?.status === 'running' && (
        <Button size="sm" variant="outline" onClick={() => review.mutate(result.runId)}>Refresh review</Button>
      )}
      {result?.output && (
        <div className="space-y-2" aria-live="polite">
          <p className="text-[var(--text-secondary)]">
            {result.execution?.source === 'template' ? 'Offline checklist' : 'AI review'} · Skill v{result.version}
          </p>
          {result.output.findings.map((finding, index) => (
            <div key={index} className="space-y-0.5">
              <p>{finding.observation}</p>
              <blockquote className="border-l-2 border-[var(--border)] pl-2 text-[var(--text-secondary)]">
                {finding.quote} <span>({finding.field})</span>
              </blockquote>
            </div>
          ))}
          {result.output.questions.length > 0 && (
            <ul className="list-disc space-y-1 pl-4">
              {result.output.questions.map((question, index) => <li key={index}>{question}</li>)}
            </ul>
          )}
        </div>
      )}
      {Boolean(history.data?.runs.length) && (
        <details>
          <summary className="cursor-pointer">Recent reviews</summary>
          <ul className="space-y-1 pt-1">
            {history.data?.runs.map(run => (
              <li key={run.runId}>
                <button type="button" className="underline" disabled={review.isPending}
                  onClick={() => review.mutate(run.runId)}>
                  {new Date(run.createdAt).toLocaleString()} · {run.status}
                </button>
              </li>
            ))}
          </ul>
        </details>
      )}
    </section>
  );
}
