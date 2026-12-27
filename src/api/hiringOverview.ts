import { supabase } from '../lib/supabase';
import { isRequirementVisibleToClientOrg } from '../lib/enterpriseLifecycle';
import { CLIENT_REVIEW_STAGES } from '../lib/offerOnboarding';
import type { Requirement, SubmissionStage } from '../types/db';

export type OverviewWorkspace = 'vendor' | 'client';
type Job = Pick<Requirement, 'id' | 'title' | 'client_org_id' | 'currency' | 'vendor_visible_budget'>;
type SubmissionRow = {
  id: string;
  candidate_id: string;
  candidate: { full_name: string } | null;
  job: Job | null;
  stage: SubmissionStage;
  validation_state: string;
  rejection_reason: string | null;
  shared_with_client_at: string | null;
  history: { to_stage: SubmissionStage; reason: string | null; created_at: string }[];
  quality: { comments: string | null }[];
  rounds: {
    id: string; scheduled_at: string; status: string;
    feedback: { decision: string; feedback: string; rater_org_id: string | null; created_at: string }[];
  }[];
};

async function allPages<T>(read: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: unknown }>) {
  const rows: T[] = [];
  for (let from = 0; ; from += 200) {
    const { data, error } = await read(from, from + 199);
    if (error) throw error;
    rows.push(...(data ?? []));
    if (!data || data.length < 200) return rows;
  }
}

export async function fetchHiringOverview(workspace: OverviewWorkspace, orgId: string) {
  if (!orgId) throw new Error('Select an organisation to view its hiring activity.');
  const vendor = workspace === 'vendor';
  const submissions = allPages<SubmissionRow>((from, to) => {
    let query = supabase.from('submissions').select(`
      id,candidate_id,stage,validation_state,rejection_reason,shared_with_client_at,
      candidate:candidate_id(full_name),job:requirement_id${vendor ? '' : '!inner'}(id,title,client_org_id,currency,vendor_visible_budget),
      history:submission_stage_history(to_stage,reason,created_at),
      quality:candidate_quality_feedback(comments),
      rounds:interviews(id,scheduled_at,status,feedback:interview_feedback(decision,feedback,rater_org_id,created_at))
    `);
    if (vendor) {
      query = query.eq('vendor_org_id', orgId).eq('quality.visible_to_vendor', true)
        .eq('rounds.feedback.visible_to_vendor', true);
    } else {
      query = query.eq('job.client_org_id', orgId).eq('is_valid', true)
        .not('shared_with_client_at', 'is', null).in('stage', CLIENT_REVIEW_STAGES);
    }
    return query.order('created_at', { ascending: false }).order('id').range(from, to)
      .overrideTypes<SubmissionRow[], { merge: false }>();
  });
  const [rows, candidates, jobs] = await Promise.all([
    submissions,
    vendor ? allPages<{id: string; full_name: string; current_title: string | null}>((from, to) =>
      supabase.from('candidates').select('id,full_name,current_title').eq('owner_vendor_org_id', orgId)
        .order('full_name').order('id').range(from, to)) : [],
    vendor ? [] : allPages<Job>((from, to) => supabase.from('requirements')
      .select('id,title,client_org_id,currency,vendor_visible_budget').eq('client_org_id', orgId)
      .eq('status', 'open').order('title').order('id').range(from, to)),
  ]);
  return {
    submissions: vendor ? rows : rows.filter(row => isRequirementVisibleToClientOrg(row.job, orgId)),
    candidates, jobs: jobs.filter(job => isRequirementVisibleToClientOrg(job, orgId)),
  };
}

export type OverviewEntry = {
  id: string; name: string; requirement: string; status: string; notes: string[];
  feedback: string[]; href: string;
};
type Card = { label: string; rows: OverviewEntry[] };

export function hiringOverviewCards(data: Awaited<ReturnType<typeof fetchHiringOverview>>, workspace: OverviewWorkspace, orgId: string, now: number): Card[] {
  const vendor = workspace === 'vendor';
  const entries = data.submissions.map(sub => {
    const history = sub.history.filter(event => vendor || event.created_at >= (sub.shared_with_client_at ?? ''))
      .sort((a, b) => b.created_at.localeCompare(a.created_at));
    const rejected = sub.stage === 'rejected' || sub.validation_state === 'rejected_by_recruiter';
    const releaseNotes = [sub.rejection_reason, ...history
      .filter(event => ['rejected', 'withdrawn'].includes(event.to_stage))
      .map(event => event.reason)];
    const released = (sub.stage === 'withdrawn' || rejected) && releaseNotes.some(note =>
      /released? to (?:the )?talent pool/i.test(note ?? ''));
    const ratings = sub.rounds.flatMap(round => round.feedback).sort((a,b) => b.created_at.localeCompare(a.created_at));
    const latestDecision = ratings.find(rating => rating.rater_org_id === sub.job?.client_org_id)?.decision;
    const stageLabels: Record<SubmissionStage, string> = {
      applied: 'Submitted', recruiter_review: 'Recruiter review', client_review: 'Under review',
      interviewing: 'Interview', offered: 'Offered', offer_accepted: 'Offer accepted',
      offer_declined: 'Offer declined', onboarded: 'Onboarded', rejected: 'Rejected', withdrawn: 'Withdrawn',
    };
    const active = sub.stage === 'client_review' || sub.stage === 'interviewing';
    const shortlisted = active && latestDecision === 'advance';
    const status = released ? (rejected ? 'Rejected and released to talent pool' : 'Released to talent pool')
      : rejected ? 'Rejected' : shortlisted && sub.stage === 'client_review' ? 'Shortlisted' : stageLabels[sub.stage];
    const notes = [sub.rejection_reason, ...history.map(event => event.reason && `${stageLabels[event.to_stage]} — ${event.reason}`)];
    const feedback = [...ratings.map(rating => rating.feedback || rating.decision),
      ...sub.quality.map(rating => rating.comments || 'Quality assessment recorded')];
    const row: OverviewEntry = {
      id: sub.id, name: sub.candidate?.full_name || 'Candidate', requirement: sub.job?.title || 'Requirement',
      status, notes: [...new Set(notes.filter((note): note is string => Boolean(note)))], feedback,
      href: vendor ? `/vendor/submissions?subId=${sub.id}` : `/client/candidates?subId=${sub.id}`,
    };
    return { sub, row, shortlisted, released };
  });
  const shared = entries.filter(entry => entry.sub.shared_with_client_at);
  const selected = shared.filter(({sub}) => ['offered','offer_accepted','onboarded'].includes(sub.stage));
  const card = (label: string, subset: typeof entries): Card => ({ label, rows: subset.map(e => e.row) });
  const common = [
    card(vendor ? 'Under review' : 'Awaiting review', shared.filter(e => e.row.status === 'Under review')),
    card('Shortlisted', shared.filter(e => e.shortlisted)),
    card('Selected candidates', selected),
    card('Rejected', (vendor ? entries : shared).filter(e => e.row.status === 'Rejected')),
  ];
  if (vendor) return [
    { label: 'Candidates added', rows: data.candidates.map(c => ({ id: c.id, name: c.full_name,
      requirement: c.current_title || '—', status: 'Talent pool', notes: [], feedback: [], href: `/vendor/candidates/${c.id}` })) },
    card('Submitted to HireNest', entries), card('Client submissions', shared),
    card('Feedback received', entries.filter(e => e.row.feedback.length > 0)),
    card('Recruiter Review', entries.filter(e => e.row.status === 'Recruiter review')),
    ...common, card('Interview', shared.filter(e => e.sub.stage === 'interviewing')),
    card('Released to talent pool', entries.filter(e => e.released)),
  ];
  return [
    { label: 'Open requirements', rows: data.jobs.map(job => ({ id: job.id, name: job.title, requirement: '—',
      status: 'Open', notes: [], feedback: [], href: `/client/requirements/${job.id}` })) },
    card('Candidates received', shared), ...common,
    card('Pending feedback', shared.filter(({sub}) => sub.rounds.some(r => r.status === 'completed' &&
      !r.feedback.some(f => f.rater_org_id === orgId)))),
    { label: 'Upcoming interviews', rows: shared.flatMap(({sub,row}) => sub.rounds.filter(r =>
      r.status === 'scheduled' && Date.parse(r.scheduled_at) >= now).map(r => ({
        ...row, id: r.id, status: new Date(r.scheduled_at).toLocaleString(),
        href: `/client/interviews?interviewId=${r.id}`,
      }))) },
  ];
}
