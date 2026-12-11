import { supabase } from '../lib/supabase';
import { CLIENT_REVIEW_STAGES, isSubmissionApprovedForClientVisibility } from '../lib/offerOnboarding';
import type {
  AppRole,
  ApplyToRequirementResult,
  Candidate,
  CandidateMatch,
  CandidateSource,
  Requirement,
  SharedFteEmployment,
  Submission,
  SubmissionAssessment,
  SubmissionClarification,
  SubmissionStage,
  SubmissionStageHistory,
  SubmitCandidateResult,
  ValidationInterview,
} from '../types/db';

const DEFAULT_PAGE_SIZE = 25;

const INTERNAL_SUBMISSION_FIELDS =
  '*, candidates:candidate_id(*, candidate_employment(*), source_vendor:source_vendor_org_id(id, name), owner_vendor:owner_vendor_org_id(id, name)), requirements:requirement_id(*, organizations:client_org_id(id, name)), organizations:vendor_org_id(id, name)';
const CLIENT_SUBMISSION_FIELDS =
  'id, requirement_id, candidate_id, stage, stage_changed_at, shared_with_client_at, is_valid, created_at, updated_at, validation_state, rejected_at, rejection_reason, candidates:candidate_id(id, full_name, current_title, location, total_experience_years, relevant_experience_years:parsed_data->relevant_experience_years, preferred_location:parsed_data->>preferred_location, notice_period_days:parsed_data->notice_period_days, skills, summary), requirements:requirement_id!inner(id, title, description, skills, min_experience, max_experience, client_org_id, currency, vendor_visible_budget, status, location, work_mode, employment_type, organizations:client_org_id(id, name))';

export async function fetchSubmissions(params: {
  page?: number;
  pageSize?: number;
  requirementId?: string;
  candidateId?: string;
  vendorOrgId?: string;
  clientOrgId?: string | null;
  enforceClientGate?: boolean;
  stage?: SubmissionStage | '';
  source?: CandidateSource | '';
  isValid?: boolean;
}): Promise<{ data: Submission[]; count: number }> {
  const page = params.page || 1;
  const pageSize = params.pageSize || DEFAULT_PAGE_SIZE;
  const from = (page - 1) * pageSize;
  const to = from + pageSize - 1;

  if (params.enforceClientGate && !params.clientOrgId) return { data: [], count: 0 };

  const queryFields = params.clientOrgId ? CLIENT_SUBMISSION_FIELDS : INTERNAL_SUBMISSION_FIELDS;
  let query = supabase.from('submissions').select(queryFields, { count: 'exact' })
    .order('created_at', { ascending: false }).range(from, to);

  if (params.clientOrgId) {
    query = query.eq('requirements.client_org_id', params.clientOrgId)
      .not('shared_with_client_at', 'is', null)
      .eq('is_valid', true).in('stage', CLIENT_REVIEW_STAGES);
  }
  if (params.requirementId) query = query.eq('requirement_id', params.requirementId);
  if (params.candidateId) query = query.eq('candidate_id', params.candidateId);
  if (params.vendorOrgId) query = query.eq('vendor_org_id', params.vendorOrgId);
  if (params.stage) query = query.eq('stage', params.stage);
  if (params.source) query = query.eq('source', params.source);
  if (params.isValid !== undefined) query = query.eq('is_valid', params.isValid);

  const { data, error, count } = await query.overrideTypes<Submission[], { merge: false }>();
  if (error) throw error;
  const rawList = data || [];

  if (params.enforceClientGate || params.clientOrgId) {
    const filtered = rawList.filter((sub) =>
      sub.requirements && sub.shared_with_client_at && isSubmissionApprovedForClientVisibility(sub, params.clientOrgId)
    );
    return { data: filtered, count: count || filtered.length };
  }

  return { data: rawList, count: count || 0 };
}

export async function fetchSubmissionById(id: string, clientOrgId?: string | null): Promise<Submission | null> {
  if (clientOrgId === null) return null;
  let query = supabase.from('submissions')
    .select(clientOrgId ? CLIENT_SUBMISSION_FIELDS : INTERNAL_SUBMISSION_FIELDS).eq('id', id);
  if (clientOrgId) {
    query = query.eq('requirements.client_org_id', clientOrgId).not('shared_with_client_at', 'is', null);
  }
  const { data, error } = await query.maybeSingle().overrideTypes<Submission, { merge: false }>();
  if (error) throw error;
  return data && (!clientOrgId || isSubmissionApprovedForClientVisibility(data, clientOrgId)) ? data : null;
}

export async function fetchClientSubmissionStageCounts(clientOrgId: string, requirementId?: string) {
  const counts: Partial<Record<SubmissionStage, number>> = {};
  let total = 0;
  const pageSize = 500;
  for (let from = 0; ; from += pageSize) {
    let query = supabase.from('submissions')
      .select('id, stage, is_valid, shared_with_client_at, requirements:requirement_id!inner(id, currency, client_org_id, vendor_visible_budget)')
      .eq('requirements.client_org_id', clientOrgId).not('shared_with_client_at', 'is', null)
      .eq('is_valid', true).in('stage', CLIENT_REVIEW_STAGES);
    if (requirementId) query = query.eq('requirement_id', requirementId);
    const { data, error } = await query.order('id').range(from, from + pageSize - 1)
      .overrideTypes<Submission[], { merge: false }>();
    if (error) throw error;
    for (const submission of data) {
      if (isSubmissionApprovedForClientVisibility(submission, clientOrgId)) {
        counts[submission.stage] = (counts[submission.stage] ?? 0) + 1;
        total++;
      }
    }
    if (data.length < pageSize) return { total, counts };
  }
}

export async function fetchSharedProfileDetails(submissionId: string, clientOrgId: string): Promise<{
  employment: SharedFteEmployment | null;
  contacts: { phone: string | null; email: string | null; address: string | null } | null;
}> {
  const { data, error } = await supabase.auth.getSession();
  if (error) throw error;
  if (!data.session) throw new Error('Sign in to view the shared profile.');
  const params = new URLSearchParams({ clientOrgId });
  const response = await fetch(`/api/client/submissions/${encodeURIComponent(submissionId)}/profile-details?${params}`, {
    headers: { Authorization: `Bearer ${data.session.access_token}` },
  });
  if (!response.ok) throw new Error('Could not load the shared profile details.');
  return response.json();
}

export async function fetchClientResumeLink(
  submissionId: string, clientOrgId: string, preview: boolean,
): Promise<{ url: string; fileName: string }> {
  const { data, error } = await supabase.auth.getSession();
  if (error) throw error;
  if (!data.session) throw new Error('Sign in to access the shared resume.');
  const params = new URLSearchParams({ clientOrgId, preview: String(preview) });
  const response = await fetch(`/api/client/submissions/${encodeURIComponent(submissionId)}/resume?${params}`, {
    headers: { Authorization: `Bearer ${data.session.access_token}` },
  });
  const result = await response.json().catch(() => null);
  if (!response.ok || typeof result?.url !== 'string' || typeof result?.fileName !== 'string') {
    throw new Error(result?.error || 'Could not access the resume.');
  }
  return result;
}

export async function fetchClientSubmissionFitment(submissionId: string, clientOrgId: string): Promise<{
  match: CandidateMatch;
  candidate: Pick<Candidate, 'full_name' | 'current_title' | 'location' | 'total_experience_years'>;
  requirement: Pick<Requirement, 'title' | 'location' | 'work_mode' | 'min_experience' | 'max_experience'>;
  assessment: Pick<SubmissionAssessment, 'recruiter_match_pct' | 'recruiter_matched_skills' |
    'recruiter_missing_skills' | 'reviewed_at'> | null;
}> {
  const { data, error } = await supabase.auth.getSession();
  if (error) throw error;
  if (!data.session) throw new Error('Sign in to view the shared scorecard.');
  const params = new URLSearchParams({ clientOrgId });
  const response = await fetch(`/api/client/submissions/${encodeURIComponent(submissionId)}/fitment?${params}`, {
    headers: { Authorization: `Bearer ${data.session.access_token}` },
  });
  if (!response.ok) {
    throw new Error(response.status === 404 ? 'Shared candidate scorecard not found.' : 'Could not load the shared scorecard.');
  }
  return response.json();
}

export async function fetchSubmissionStageHistory(
  submissionId: string
): Promise<SubmissionStageHistory[]> {
  const { data, error } = await supabase
    .from('submission_stage_history')
    .select('*, profiles:actor_id(id, full_name, role)')
    .eq('submission_id', submissionId)
    .order('created_at', { ascending: true });
  if (error) throw error;
  return (data || []) as SubmissionStageHistory[];
}

export async function fetchStageTransitions(
  submissionIds: string[]
): Promise<Pick<SubmissionStageHistory, 'submission_id' | 'to_stage' | 'created_at'>[]> {
  if (submissionIds.length === 0) return [];
  const { data, error } = await supabase
    .from('submission_stage_history')
    .select('submission_id, to_stage, created_at')
    .in('submission_id', submissionIds)
    .order('created_at', { ascending: true });
  if (error) throw error;
  return (data || []) as Pick<SubmissionStageHistory, 'submission_id' | 'to_stage' | 'created_at'>[];
}

// Section 5.4 Pipeline RPCs
export async function submitCandidateRpc(params: {
  p_requirement_id: string;
  p_candidate_id: string;
  p_notes?: string | null;
}): Promise<SubmitCandidateResult> {
  // Vendors can see open requirements before HQ creates their formal share row; make sure it
  // exists (no-op for internal users, and never overrides a share HQ revoked).
  try {
    const { data: sess } = await supabase.auth.getSession();
    const token = sess?.session?.access_token;
    if (token) {
      const res = await fetch(`/api/vendor/requirements/${encodeURIComponent(params.p_requirement_id)}/ensure-share`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: '{}',
      });
      if (res.status === 403 || res.status === 404) {
        const body = await res.json().catch(() => ({}));
        // 403 for non-vendors just means "not a vendor"; only surface vendor-specific refusals.
        if (body?.error && /withdrawn|not open|not approved/i.test(String(body.error))) {
          throw new Error(String(body.error));
        }
      }
    }
  } catch (e) {
    if (e instanceof Error && /withdrawn|not open|not approved/i.test(e.message)) throw e;
  }
  const { data, error } = await supabase.rpc('submit_candidate', params);
  if (error) throw error;
  const result = data as SubmitCandidateResult;

  if (result && result.status === 'created' && !result.auto_rejected && result.submission_id) {
    void fetch('/api/submissions/notify-submission', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ submissionId: result.submission_id }),
    }).catch((err) => console.warn('[notify-submission] error:', err));
  }
  return result;
}

export async function applyToRequirementRpc(
  requirementId: string
): Promise<ApplyToRequirementResult> {
  const { data, error } = await supabase.rpc('apply_to_requirement', {
    p_requirement_id: requirementId,
  });
  if (error) throw error;
  const result = data as ApplyToRequirementResult;
  if (result && result.status === 'created' && result.submission_id) {
    void fetch('/api/submissions/notify-submission', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ submissionId: result.submission_id }),
    }).catch((err) => console.warn('[notify-submission] error:', err));
  }
  return result;
}

export async function transitionSubmissionRpc(params: {
  p_submission_id: string;
  p_to: SubmissionStage;
  p_reason?: string | null;
}): Promise<void> {
  const { error } = await supabase.rpc('transition_submission', params);
  if (error) throw error;
}

export async function markSubmissionInvalidRpc(params: {
  p_submission_id: string;
  p_reason: string;
}): Promise<void> {
  const { error } = await supabase.rpc('mark_submission_invalid', params);
  if (error) throw error;
}

// Section 5.5: Submission stage rules (enforced by DB; mirrored in UI)
const ALLOWED_STAGE_GRAPH: Record<SubmissionStage, SubmissionStage[]> = {
  applied: ['recruiter_review', 'rejected', 'withdrawn'],
  recruiter_review: ['client_review', 'rejected', 'withdrawn'],
  client_review: ['interviewing', 'rejected', 'withdrawn'],
  interviewing: ['offered', 'rejected', 'withdrawn'],
  offered: ['offer_accepted', 'offer_declined', 'withdrawn'],
  offer_accepted: ['onboarded', 'withdrawn'],
  offer_declined: [],
  rejected: [],
  withdrawn: [],
  onboarded: [],
};

export function getAllowedTransitions(
  currentStage: SubmissionStage,
  role: AppRole
): SubmissionStage[] {
  const nextStages = ALLOWED_STAGE_GRAPH[currentStage] || [];
  if (role === 'admin' || role === 'recruiter') {
    return nextStages;
  }
  if (role === 'client_manager' || role === 'client_member') {
    if (currentStage === 'client_review') {
      return nextStages.filter((s) => s === 'interviewing' || s === 'rejected');
    }
    if (currentStage === 'interviewing') {
      return nextStages.filter((s) => s === 'offered' || s === 'rejected');
    }
    if (currentStage === 'offered') {
      return nextStages.filter((s) => s === 'offer_accepted' || s === 'offer_declined');
    }
    if (currentStage === 'offer_accepted') {
      return nextStages.filter((s) => s === 'onboarded');
    }
    return [];
  }
  if (role === 'vendor_admin' || role === 'vendor_recruiter' || role === 'candidate') {
    return nextStages.filter((s) => s === 'withdrawn');
  }
  return [];
}

export function transitionRequiresReason(targetStage: SubmissionStage): boolean {
  return (
    targetStage === 'rejected' ||
    targetStage === 'withdrawn' ||
    targetStage === 'offer_declined'
  );
}

// ------------------------------------------------------------------
// Admin-recruiter validation gate (04_admin_review_gate.sql)
// ------------------------------------------------------------------

export async function fetchSubmissionAssessment(
  submissionId: string
): Promise<SubmissionAssessment | null> {
  const { data, error } = await supabase
    .from('submission_assessments')
    .select('*')
    .eq('submission_id', submissionId)
    .maybeSingle();
  if (error) throw error;
  return (data || null) as SubmissionAssessment | null;
}

export async function fetchValidationInterview(
  submissionId: string
): Promise<ValidationInterview | null> {
  const { data, error } = await supabase
    .from('validation_interviews')
    .select('*')
    .eq('submission_id', submissionId)
    .maybeSingle();
  if (error) throw error;
  return (data || null) as ValidationInterview | null;
}

export async function fetchSubmissionClarifications(
  submissionId: string
): Promise<SubmissionClarification[]> {
  const { data, error } = await supabase
    .from('submission_clarifications')
    .select('*')
    .eq('submission_id', submissionId)
    .order('created_at', { ascending: false });
  if (error) throw error;
  return (data || []) as SubmissionClarification[];
}

export async function reviewSubmissionAssessmentRpc(params: {
  p_submission_id: string;
  p_patch: Record<string, unknown>;
  p_reason?: string | null;
}): Promise<void> {
  const { error } = await supabase.rpc('review_submission_assessment', params);
  if (error) throw error;
}

export async function recordValidationInterviewRpc(params: {
  p_submission_id: string;
  p_scheduled_at: string;
  p_duration_minutes: number;
  p_mode: string;
  p_attendance: 'attended' | 'no_show' | 'rescheduled';
  p_communication_score: number | null;
  p_technical_score: number | null;
  p_verified_skills: string[];
  p_missing_skills: string[];
  p_notes: string | null;
  p_recommendation: 'approve' | 'reject' | 'needs_clarification';
}): Promise<string> {
  const { data, error } = await supabase.rpc('record_validation_interview', params);
  if (error) throw error;
  return data as string;
}

export async function approveSubmissionRpc(submissionId: string): Promise<void> {
  const { error } = await supabase.rpc('approve_submission', {
    p_submission_id: submissionId,
  });
  if (error) throw error;
}

export async function requestClarificationRpc(params: {
  p_submission_id: string;
  p_missing_skills: string[];
  p_questions: string;
}): Promise<string> {
  const { data, error } = await supabase.rpc('request_clarification', params);
  if (error) throw error;
  return data as string;
}

export async function resolveClarificationRpc(params: {
  p_clarification_id: string;
  p_mark_resolved?: boolean;
}): Promise<void> {
  const { error } = await supabase.rpc('resolve_clarification', params);
  if (error) throw error;
}

export async function submitClarificationResponseRpc(clarificationId: string, response: string): Promise<void> {
  const { error } = await supabase.rpc('submit_clarification_response', {
    p_clarification_id: clarificationId,
    p_response: response,
  });
  if (error) throw error;
}

/** Returns the total number of submissions made by this vendor org. */
export async function getVendorSubmissionCount(vendorOrgId: string): Promise<number> {
  const { data, error } = await supabase.rpc('get_vendor_submission_count', {
    p_vendor_org_id: vendorOrgId,
  });
  if (error) throw error;
  return (data as number) ?? 0;
}

/** Returns true if the vendor org has a verified NDA. */
export async function vendorNdaIsVerified(vendorOrgId: string): Promise<boolean> {
  const { data, error } = await supabase.rpc('vendor_nda_is_verified', {
    p_vendor_org_id: vendorOrgId,
  });
  if (error) throw error;
  return Boolean(data);
}

export const VALIDATION_STATE_LABELS: Record<string, string> = {
  pending_assessment: 'Pending Assessment Review',
  pending_interview: 'Pending Validation Interview',
  pending_clarification: 'Awaiting Clarification',
  approved: 'Approved by Admin Recruiter',
  rejected_by_recruiter: 'Rejected by Admin Recruiter',
};
