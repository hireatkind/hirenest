import { queryOptions } from '@tanstack/react-query';
import { supabase } from '../lib/supabase';
import { createResumeMatchInput, hasResumeExtraction, withSavedResumeExtraction } from '../lib/resumeMatch';
import { buildSafeResumeStoragePath } from '../lib/hash';
import { extractStructuredFieldsFromText, parseResumeFile } from '../lib/resumeParser';
import {
  computeFineTunedCandidateMatch,
  decomposeCompoundSkills,
} from '../lib/matchingEngine';
import {
  isRequirementSoftDeleted,
} from '../lib/enterpriseLifecycle';
import { fetchCurrentVendorCapabilities, hydrateDeletedRequirementsFromBackend, queryRequirementsForScope } from './requirements';
import { matchesVendorCapabilities } from '../lib/vendorRequirementEligibility';
import type {
  Candidate,
  CandidateContacts,
  CandidateMatch,
  CandidateSource,
  CreateCandidateResult,
  DuplicateCheckResult,
  Requirement,
} from '../types/db';

const DEFAULT_PAGE_SIZE = 25;

export async function fetchCandidates(params: {
  page?: number;
  pageSize?: number;
  originalSource?: CandidateSource | '';
  ownerVendorOrgId?: string;
  skill?: string;
  minExp?: number;
  maxExp?: number;
  search?: string;
  employmentType?: string;
  noticePeriod?: string;
}): Promise<{ data: Candidate[]; count: number }> {
  const page = params.page || 1;
  const pageSize = params.pageSize || DEFAULT_PAGE_SIZE;
  const from = (page - 1) * pageSize;
  const to = from + pageSize - 1;

  let query = supabase
    .from('candidates')
    .select(
      `*, source_vendor:source_vendor_org_id(id, name), owner_vendor:owner_vendor_org_id(id, name), candidate_contacts(*), candidate_employment${params.employmentType || params.noticePeriod ? '!inner' : ''}(*)`,
      { count: 'exact' }
    )
    .order('created_at', { ascending: false })
    .range(from, to);

  if (params.employmentType) query = query.eq('candidate_employment.employment_type', params.employmentType);
  if (params.noticePeriod) query = query.eq('candidate_employment.notice_period', params.noticePeriod);
  if (params.originalSource) query = query.eq('original_source', params.originalSource);
  if (params.ownerVendorOrgId === '__admin__') {
    query = query.is('owner_vendor_org_id', null);
  } else if (params.ownerVendorOrgId) {
    query = query.eq('owner_vendor_org_id', params.ownerVendorOrgId);
  }
  if (params.skill?.trim()) {
    query = query.contains('skills', [params.skill.trim()]);
  }
  if (params.minExp !== undefined && !Number.isNaN(params.minExp)) {
    query = query.gte('total_experience_years', params.minExp);
  }
  if (params.maxExp !== undefined && !Number.isNaN(params.maxExp)) {
    query = query.lte('total_experience_years', params.maxExp);
  }
  if (params.search?.trim()) {
    query = query.ilike('full_name', `%${params.search.trim()}%`);
  }

  const { data, error, count } = await query;
  if (error) throw error;
  return { data: (data || []) as Candidate[], count: count || 0 };
}

export async function fetchCandidateById(id: string): Promise<Candidate | null> {
  const { data, error } = await supabase
    .from('candidates')
    .select(
      '*, source_vendor:source_vendor_org_id(id, name), owner_vendor:owner_vendor_org_id(id, name)'
    )
    .eq('id', id)
    .maybeSingle();
  if (error) throw error;
  return data as Candidate | null;
}

export async function fetchMyCandidateProfile(userId: string): Promise<Candidate | null> {
  const { data, error } = await supabase
    .from('candidates')
    .select('*')
    .eq('user_id', userId)
    .maybeSingle();
  if (error) throw error;
  return data as Candidate | null;
}

export async function fetchCandidateContacts(
  candidateId: string
): Promise<CandidateContacts | null> {
  const { data, error } = await supabase
    .from('candidate_contacts')
    .select('*')
    .eq('candidate_id', candidateId)
    .maybeSingle();
  if (error) return null; // Clients cannot read candidate_contacts per RLS
  return data as CandidateContacts | null;
}

export async function fetchCandidateNameById(id: string): Promise<string | null> {
  const { data } = await supabase
    .from('candidates')
    .select('full_name')
    .eq('id', id)
    .maybeSingle();
  return data?.full_name ?? null;
}

// Section 5.4 RPCs: check_candidate_duplicate & create_candidate
export async function checkCandidateDuplicate(params: {
  p_email?: string | null;
  p_phone?: string | null;
  p_resume_hash?: string | null;
}): Promise<DuplicateCheckResult> {
  const { data, error } = await supabase.rpc('check_candidate_duplicate', params);
  if (error) throw error;
  return data as DuplicateCheckResult;
}

export async function createCandidateRpc(params: {
  p_employment?: Record<string, unknown>;
  p_full_name: string;
  p_email?: string | null;
  p_phone?: string | null;
  p_linkedin_url?: string | null;
  p_current_title?: string | null;
  p_location?: string | null;
  p_total_experience_years?: number | null;
  p_skills?: string[];
  p_summary?: string | null;
  p_resume_hash?: string | null;
}): Promise<CreateCandidateResult> {
  const { p_employment, ...candidate } = params;
  const { data, error } = p_employment
    ? await supabase.rpc('create_candidate_with_employment', { p_candidate: candidate, p_employment })
    : await supabase.rpc('create_candidate', candidate);
  if (error) throw error;
  return data as CreateCandidateResult;
}

// Candidate uploads commit before matching so slow match calculations cannot
// roll back the candidate and employment details.
export async function createBulkCandidateRpc(params: Parameters<typeof createCandidateRpc>[0]): Promise<CreateCandidateResult> {
  const { p_employment, ...candidate } = params;
  const { data, error } = await supabase.rpc('create_candidate_for_bulk', {
    p_candidate: candidate,
    p_employment: p_employment ?? {},
  });
  if (error) throw error;
  return data as CreateCandidateResult;
}

export async function finishBulkCandidateMatches(candidateId: string): Promise<void> {
  // Each call writes only one match, keeping database work below the request
  // timeout. The RPC checks candidate ownership on every call.
  for (let i = 0; i < 1000; i += 1) {
    const { data, error } = await supabase.rpc('recompute_next_candidate_match_for_import', {
      p_candidate_id: candidateId,
    });
    if (error) throw error;
    if (!data) return;
  }
  throw new Error('Candidate saved, but match calculation is still pending.');
}

// Section 5.3: Allowed direct update on candidates & candidate_contacts
export async function updateCandidateProfile(
  candidateId: string,
  payload: Partial<
    Pick<
      Candidate,
      | 'full_name'
      | 'current_title'
      | 'location'
      | 'total_experience_years'
      | 'skills'
      | 'summary'
      | 'resume_path'
      | 'resume_hash'
      | 'parsed_data'
    >
  >
): Promise<Candidate> {
  const { data, error } = await supabase
    .from('candidates')
    .update(payload)
    .eq('id', candidateId)
    .select('*')
    .single();
  if (error) throw error;
  return data as Candidate;
}

/** Admin-only: set or clear the owner vendor org on any candidate. */
export async function reassignCandidateVendor(
  candidateId: string,
  vendorOrgId: string | null
): Promise<void> {
  const { error } = await supabase.rpc('admin_reassign_candidate_vendor', {
    p_candidate_id: candidateId,
    p_vendor_org_id: vendorOrgId,
  });
  if (error) throw error;
}

export async function updateCandidateContacts(
  candidateId: string,
  payload: {
    email: string | null;
    phone: string | null;
    linkedin_url: string | null;
  }
): Promise<void> {
  const { error } = await supabase
    .from('candidate_contacts')
    .update({
      email: payload.email,
      phone: payload.phone,
      linkedin_url: payload.linkedin_url,
    })
    .eq('candidate_id', candidateId);
  if (error) throw error;
}

// Private storage bucket `resumes`: upload and 5-minute signed URL
export async function uploadCandidateResume(
  candidateId: string,
  file: File,
  resumeHash: string,
  options: { reparse?: boolean; batchAuthorizationConfirmed?: boolean; submissionId?: string | null; clarificationId?: string | null; documentKind?: 'resume' | 'supporting' } = {}
): Promise<string> {
  const signature = new Uint8Array(await file.slice(0, 8).arrayBuffer());
  const ascii = String.fromCharCode(...signature);
  const validSignature = file.name.toLowerCase().endsWith('.pdf')
    ? ascii.startsWith('%PDF-')
    : file.name.toLowerCase().endsWith('.docx')
      ? signature[0] === 0x50 && signature[1] === 0x4b && signature[2] === 0x03 && signature[3] === 0x04
      : file.name.toLowerCase().endsWith('.doc')
        ? signature[0] === 0xd0 && signature[1] === 0xcf && signature[2] === 0x11 && signature[3] === 0xe0
        : false;
  if (!validSignature) throw new Error('The file contents do not match a supported PDF, DOC, or DOCX file.');
  const { data: authData, error: authError } = await supabase.auth.getUser();
  if (authError || !authData.user) throw authError || new Error('Sign in to upload evidence.');
  const { data: actor, error: actorError } = await supabase
    .from('profiles')
    .select('role, organizations:org_id(strategic_partner_enabled)')
    .eq('id', authData.user.id)
    .single();
  if (actorError) throw actorError;
  const organizations = actor.organizations;
  const organization = Array.isArray(organizations) ? organizations[0] : organizations;
  let actorRole: string = actor.role;
  if (organization?.strategic_partner_enabled) {
    const { data: access, error } = await supabase.rpc('get_partner_workspace_access');
    if (error || !access?.active_role) throw error || new Error('Workspace access is not approved.');
    actorRole = access.active_role;
  }
  const isCandidate = actorRole === 'candidate';
  const candidateAuthorized = isCandidate || options.batchAuthorizationConfirmed === true ||
    (typeof window !== 'undefined' && window.confirm(
      'Confirm that this resume was provided by the candidate or that the candidate authorised you to upload it.'
    ));
  if (!candidateAuthorized) {
    throw new Error('Candidate authorisation is required before uploading this resume.');
  }

  const sourceChannel = isCandidate ? 'candidate_portal'
    : actorRole.startsWith('vendor_') ? 'vendor_portal'
      : actorRole === 'admin' || actorRole === 'hq_admin' ? 'admin_portal'
        : 'recruiter_portal';
  // Preserve parsed claims as pending evidence; never overwrite the accepted
  // candidate profile or allow a candidate claim to increase a match score.
  let parsedClaims: Record<string, unknown> = {};
  if (options.documentKind !== 'supporting' && options.reparse !== false) {
    try {
      const parsed = await parseResumeFile(file, AbortSignal.timeout(12_000));
      parsedClaims = {
        ...parsed,
        email: undefined,
        phone: undefined,
        linkedin_url: undefined,
        parsed_at: new Date().toISOString(),
      };
    } catch {
      parsedClaims = {};
    }
  }

  // Browsers can leave the MIME type blank for Word files. Use the verified signature.
  const mimeType = ascii.startsWith('%PDF-') ? 'application/pdf'
    : signature[0] === 0x50 ? 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
      : 'application/msword';
  const storagePath = buildSafeResumeStoragePath(candidateId, file.name);
  const uploadBody = file.type === mimeType ? file : file.slice(0, file.size, mimeType);
  const { error: uploadError } = await supabase.storage
    .from('resumes')
    .upload(storagePath, uploadBody, { cacheControl: '3600', upsert: false });
  if (uploadError) throw uploadError;

  const { error: registerError } = await supabase.rpc('register_candidate_evidence_document', {
    p_candidate_id: candidateId,
    p_submission_id: options.submissionId ?? null,
    p_clarification_id: options.clarificationId ?? null,
    p_document_kind: options.documentKind || 'resume',
    p_storage_path: storagePath,
    p_file_name: file.name,
    p_mime_type: mimeType,
    p_file_size_bytes: file.size,
    p_sha256: resumeHash,
    p_source_channel: sourceChannel,
    p_candidate_authorized: candidateAuthorized,
    p_parsed_claims: parsedClaims,
  });
  if (registerError) {
    await supabase.storage.from('resumes').remove([storagePath]);
    throw registerError;
  }

  // Tell open screens to recompute matches against the new resume.
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('hirenest:resume-evidence-uploaded', { detail: { candidateId } }));
  }

  return storagePath;
}

export async function fetchCandidateEvidenceHistory(candidateId: string) {
  const { data, error } = await supabase
    .from('candidate_evidence_documents')
    .select('id,candidate_id,document_kind,version_number,file_name,storage_path,source_channel,review_status,verification_status,uploaded_by,uploader_role,sha256,review_reason,is_latest_candidate_submitted,created_at')
    .eq('candidate_id', candidateId)
    .order('created_at', { ascending: false });
  if (error) throw error;
  return data || [];
}

/** Registered resume revisions are ordered by version, including pending uploads. */
const RESUME_MATCH_DOCUMENT_FIELDS = 'id,version_number,file_name,storage_path,sha256,review_status,parsed_claims';

export async function fetchLatestCandidateResume(candidateId: string) {
  const { data, error } = await supabase
    .from('candidate_evidence_documents')
    .select(RESUME_MATCH_DOCUMENT_FIELDS)
    .eq('candidate_id', candidateId)
    .eq('document_kind', 'resume')
    .eq('is_latest_candidate_submitted', true)
    .maybeSingle();
  if (error) throw error;
  return data;
}

type ResumeMatchDocumentRow = NonNullable<Awaited<ReturnType<typeof fetchLatestCandidateResume>>>;

export async function fetchLatestSubmissionResumeVersions(
  candidateIds: string[],
): Promise<Record<string, ResumeMatchDocumentRow>> {
  const { data, error } = await supabase
    .from('candidate_evidence_documents')
    .select(`candidate_id,${RESUME_MATCH_DOCUMENT_FIELDS}`)
    .in('candidate_id', candidateIds)
    .eq('document_kind', 'resume')
    .eq('is_latest_candidate_submitted', true);
  if (error) throw error;
  return Object.fromEntries((data ?? []).map((row) => [row.candidate_id, row]));
}

export function resumeMatchInputQueryOptions(
  document: Awaited<ReturnType<typeof fetchLatestCandidateResume>> | undefined,
  viewerId: string | undefined,
) {
  return queryOptions({
    queryKey: ['resume_matching_input', viewerId, document?.id, document?.sha256, document?.review_status],
    queryFn: () => readCandidateResumeForMatch(document!),
    enabled: Boolean(document && document.review_status !== 'rejected'),
    staleTime: (query) => query.state.data?.usesSavedExtractionOnly ? 60_000 : Infinity,
    retry: false,
  });
}

export async function readCandidateResumeForMatch(
  document: NonNullable<Awaited<ReturnType<typeof fetchLatestCandidateResume>>>,
) {
  if (document.review_status === 'rejected') {
    throw new Error(`Resume v${document.version_number} was rejected. Upload a new revision to run matching.`);
  }
  return withSavedResumeExtraction(document, async () => {
    const file = new File([await downloadResumeFile(document.storage_path)], document.file_name);
    const { readResumeText } = await import('../lib/resumeText');
    const text = await readResumeText(new Uint8Array(await file.arrayBuffer())).catch(() => '');
    const saved = document.parsed_claims;
    if (!text.trim() && hasResumeExtraction(saved)) {
      return { ...createResumeMatchInput(document, saved, ''), usesSavedExtractionOnly: true };
    }
    const parsed = hasResumeExtraction(saved) ? saved : text.trim()
      ? { ...extractStructuredFieldsFromText(text, file.name) }
      : { ...await parseResumeFile(file, AbortSignal.timeout(15_000)) };
    if (parsed.parseSource !== 'document_text' && parsed.parseSource !== 'ai_and_document') {
      throw new Error(`Could not read resume v${document.version_number}. Upload a text-based PDF or Word file.`);
    }
    return createResumeMatchInput(document, parsed, text);
  });
}

export async function fetchCandidateMatchHistory(candidateId: string, requirementId: string) {
  const { data, error } = await supabase
    .from('candidate_match_history')
    .select('id,computed_score,skill_score,experience_score,matched_skills,unproven_skills,engine_version,calculated_at,recorded_at')
    .eq('candidate_id', candidateId)
    .eq('requirement_id', requirementId)
    .order('recorded_at', { ascending: false });
  if (error) throw error;
  return data || [];
}

export async function reviewCandidateEvidenceDocument(params: {
  documentId: string;
  reviewStatus: 'accepted' | 'rejected';
  verificationStatus: 'candidate_reported' | 'evidence_uploaded' | 'under_review' | 'verified' | 'partially_verified' | 'not_verified' | 'rejected';
  reason: string;
}): Promise<void> {
  const { error } = await supabase.rpc('review_candidate_evidence_document', {
    p_document_id: params.documentId,
    p_review_status: params.reviewStatus,
    p_verification_status: params.verificationStatus,
    p_reason: params.reason,
  });
  if (error) throw error;
}

export async function getResumeSignedUrl(resumePath: string): Promise<string> {
  const { data, error } = await supabase.storage
    .from('resumes')
    .createSignedUrl(resumePath, 300); // 5 minutes per Section 5.2 & 10
  if (error) throw error;
  return data.signedUrl;
}

export async function downloadResumeFile(resumePath: string): Promise<Blob> {
  const { data, error } = await supabase.storage.from('resumes').download(resumePath);
  if (error) throw error;
  if (!data || data.size === 0) throw new Error('The resume file is empty or unavailable.');
  return data;
}

// Read registered resume versions without promoting pending evidence to the
// accepted profile. All reads retain the caller's existing RLS permissions.
export async function fetchCandidateResumeFiles(candidateId: string, acceptedPath?: string | null) {
  const { data, error } = await supabase.from('candidate_evidence_documents')
    .select('id,file_name,storage_path,review_status,created_at,version_number')
    .eq('candidate_id', candidateId).eq('document_kind', 'resume')
    .order('created_at', { ascending: false });
  if (error && !acceptedPath) throw error;
  const files = (data || []).filter((row) => Boolean(row.storage_path));
  if (acceptedPath && !files.some((row) => row.storage_path === acceptedPath)) {
    files.unshift({ id: 'accepted', file_name: acceptedPath.split('/').pop() || 'resume',
      storage_path: acceptedPath, review_status: 'accepted', created_at: '', version_number: 0 });
  }
  return files;
}

// Two-way deterministic matching queries (candidate_matches) enriched with JD + Resume skill fine-tuning
export async function fetchMatchesForRequirement(params: {
  requirementId: string;
  page?: number;
  pageSize?: number;
}): Promise<{ data: CandidateMatch[]; count: number }> {
  const page = params.page || 1;
  const pageSize = params.pageSize || DEFAULT_PAGE_SIZE;
  const from = (page - 1) * pageSize;
  const to = from + pageSize;

  await hydrateDeletedRequirementsFromBackend();
  const capabilities = await fetchCurrentVendorCapabilities();
  const previewOrgId = capabilities?.previewOrgId;
  let candidatePool = supabase.from('candidates')
    .select('*, source_vendor:source_vendor_org_id(id, name), owner_vendor:owner_vendor_org_id(id, name)')
    .order('created_at', { ascending: false }).limit(250);
  if (previewOrgId) candidatePool = candidatePool.eq('owner_vendor_org_id', previewOrgId);

  // Fetch requirement, existing match rows, and full candidate pool in parallel
  const [reqRes, matchesRes, candidatesRes] = await Promise.all([
    queryRequirementsForScope(capabilities)
      .eq('id', params.requirementId)
      .maybeSingle(),
    supabase
      .from('candidate_matches')
      .select(
        '*, candidates:candidate_id(*, source_vendor:source_vendor_org_id(id, name), owner_vendor:owner_vendor_org_id(id, name))'
      )
      .eq('requirement_id', params.requirementId),
    candidatePool,
  ]);

  if (matchesRes.error) throw matchesRes.error;

  const requirement = reqRes.data as Requirement | null;
  const existingMatches = ((matchesRes.data || []) as CandidateMatch[]).filter(match =>
    !previewOrgId || match.candidates?.owner_vendor_org_id === previewOrgId
  );
  const allCandidates = (candidatesRes.data || []) as Candidate[];

  // Reusable candidates (rejected, released, or from closed / on-hold requirements) must always
  // be evaluated against a new or similar requirement, even if they fall outside the newest 250.
  try {
    const { data: pastSubs } = await supabase
      .from('submissions')
      .select('candidate_id, stage, requirements:requirement_id(status)')
      .neq('requirement_id', params.requirementId)
      .limit(1500);
    const ACTIVE = new Set(['applied', 'recruiter_review', 'client_review', 'interviewing', 'offered']);
    const have = new Set(allCandidates.map((c) => c.id));
    const missing = new Set<string>();
    for (const sub of (pastSubs || []) as unknown as Array<{
      candidate_id: string;
      stage: string;
      requirements: { status: string } | { status: string }[] | null;
    }>) {
      const rq = Array.isArray(sub.requirements) ? sub.requirements[0] : sub.requirements;
      const reusable =
        sub.stage === 'rejected' ||
        sub.stage === 'withdrawn' ||
        (ACTIVE.has(sub.stage) && (rq?.status === 'closed' || rq?.status === 'filled' || rq?.status === 'on_hold'));
      if (reusable && !have.has(sub.candidate_id)) missing.add(sub.candidate_id);
    }
    const ids = Array.from(missing).slice(0, 300);
    if (ids.length > 0) {
      let extraQuery = supabase
        .from('candidates')
        .select('*, source_vendor:source_vendor_org_id(id, name), owner_vendor:owner_vendor_org_id(id, name)')
        .in('id', ids);
      if (previewOrgId) extraQuery = extraQuery.eq('owner_vendor_org_id', previewOrgId);
      const { data: extra } = await extraQuery;
      allCandidates.push(...((extra || []) as Candidate[]));
    }
  } catch {
    // Non-fatal: fall back to the standard pool.
  }

  // Match intelligence is only meaningful for ACTIVE (open) requirements.
  if (!requirement || isRequirementSoftDeleted(requirement) || requirement.status !== 'open' ||
      (capabilities && !matchesVendorCapabilities(requirement, capabilities))) {
    return { data: [], count: 0 };
  }

  // If the requirement has compound unsplit skill strings (e.g. separated by ';', '/', or 'and'),
  // decompose and normalize them in the background so future RPCs & UI chips are clean.
  const rawSkills = Array.isArray(requirement.skills) ? requirement.skills : [];
  const atomicSkills = decomposeCompoundSkills(rawSkills);
  const hasCompoundSkill = rawSkills.some((s) => /[;/\n]|,\s|\band\b/i.test(s));
  if (!previewOrgId && hasCompoundSkill && atomicSkills.length > rawSkills.length) {
    void supabase
      .from('requirements')
      .update({ skills: atomicSkills })
      .eq('id', requirement.id);
    requirement.skills = atomicSkills;
  }

  // Map existing matches by candidate_id to preserve override_score and DB IDs
  const existingByCandidateId = new Map<string, CandidateMatch>();
  for (const m of existingMatches) {
    existingByCandidateId.set(m.candidate_id, m);
  }

  // Ensure any candidate referenced in existingMatches is also in the candidate map
  const candidateMap = new Map<string, Candidate>();
  for (const c of allCandidates) {
    candidateMap.set(c.id, c);
  }
  for (const m of existingMatches) {
    if (m.candidates && !candidateMap.has(m.candidate_id)) {
      candidateMap.set(m.candidate_id, m.candidates);
    }
  }

  const enrichedMatches: CandidateMatch[] = [];
  const updatesToSync: Array<{
    id: string;
    skill_score: number;
    experience_score: number;
    computed_score: number;
    matched_skills: string[];
    unproven_skills: string[];
    experience_note: string;
    evidence: Record<string, unknown>;
  }> = [];

  for (const candidate of candidateMap.values()) {
    const existing = existingByCandidateId.get(candidate.id);
    const fineTuned = computeFineTunedCandidateMatch(requirement, candidate, existing);

    const evidencePayload: Record<string, unknown> = {
      ...(existing?.evidence || {}),
      engine: 'v2.2-4d-weighted',
      formula: '0.40*S + 0.25*E + 0.20*D + 0.15*N',
      skill_score: fineTuned.skill_score,
      experience_score: fineTuned.experience_score,
      domain_score: fineTuned.domain_score,
      seniority_score: fineTuned.seniority_score,
      dimensions: fineTuned.dimensions,
    };

    const matchRecord: CandidateMatch = {
      id: existing?.id || `${requirement.id}_${candidate.id}`,
      requirement_id: requirement.id,
      candidate_id: candidate.id,
      computed_score: fineTuned.computed_score,
      skill_score: fineTuned.skill_score,
      experience_score: fineTuned.experience_score,
      domain_score: fineTuned.domain_score,
      seniority_score: fineTuned.seniority_score,
      override_score: existing?.override_score ?? null,
      final_score: fineTuned.final_score,
      matched_skills: fineTuned.matched_skills,
      unproven_skills: fineTuned.unproven_skills,
      experience_note: fineTuned.experience_note,
      evidence: evidencePayload,
      engine_version: 'v2.2-4d-weighted',
      calculated_at: existing?.calculated_at || new Date().toISOString(),
      override_reason: existing?.override_reason ?? null,
      overridden_by: existing?.overridden_by ?? null,
      overridden_at: existing?.overridden_at ?? null,
      candidates: candidate,
      requirements: requirement,
    };

    enrichedMatches.push(matchRecord);

    if (
      existing?.id &&
      (existing.computed_score !== fineTuned.computed_score ||
        existing.skill_score !== fineTuned.skill_score ||
        (existing.evidence as Record<string, unknown> | null)?.domain_score !==
          fineTuned.domain_score ||
        JSON.stringify(existing.matched_skills) !== JSON.stringify(fineTuned.matched_skills) ||
        JSON.stringify(existing.unproven_skills) !== JSON.stringify(fineTuned.unproven_skills))
    ) {
      updatesToSync.push({
        id: existing.id,
        skill_score: fineTuned.skill_score,
        experience_score: fineTuned.experience_score,
        computed_score: fineTuned.computed_score,
        matched_skills: fineTuned.matched_skills,
        unproven_skills: fineTuned.unproven_skills,
        experience_note: fineTuned.experience_note,
        evidence: evidencePayload,
      });
    }
  }

  if (!previewOrgId && updatesToSync.length > 0) {
    void Promise.allSettled(
      updatesToSync.map((u) =>
        supabase
          .from('candidate_matches')
          .update({
            skill_score: u.skill_score,
            experience_score: u.experience_score,
            computed_score: u.computed_score,
            matched_skills: u.matched_skills,
            unproven_skills: u.unproven_skills,
            experience_note: u.experience_note,
            evidence: u.evidence,
            engine_version: 'v2.2-4d-weighted',
          })
          .eq('id', u.id)
      )
    );
  }

  enrichedMatches.sort((a, b) => {
    if (b.final_score !== a.final_score) return b.final_score - a.final_score;
    if (b.skill_score !== a.skill_score) return b.skill_score - a.skill_score;
    return b.experience_score - a.experience_score;
  });

  // Show only genuine matches (>= 70% and at least one resume skill found in the JD);
  // manually overridden scores are always kept.
  const qualified = enrichedMatches.filter(
    (m) =>
      m.override_score != null ||
      (m.final_score >= 70 && (m.matched_skills?.length ?? 0) > 0)
  );

  return {
    data: qualified.slice(from, to),
    count: qualified.length,
  };
}

export async function fetchMatchesForCandidate(params: {
  candidateId: string;
  page?: number;
  pageSize?: number;
}): Promise<{ data: CandidateMatch[]; count: number }> {
  const page = params.page || 1;
  const pageSize = params.pageSize || DEFAULT_PAGE_SIZE;
  const from = (page - 1) * pageSize;
  const to = from + pageSize;

  await hydrateDeletedRequirementsFromBackend();
  const capabilities = await fetchCurrentVendorCapabilities();
  const previewOrgId = capabilities?.previewOrgId;
  let candidateQuery = supabase.from('candidates')
    .select('*, source_vendor:source_vendor_org_id(id, name), owner_vendor:owner_vendor_org_id(id, name)')
    .eq('id', params.candidateId);
  if (previewOrgId) candidateQuery = candidateQuery.eq('owner_vendor_org_id', previewOrgId);

  const [candRes, matchesRes, reqsRes, catalogRes] = await Promise.all([
    candidateQuery.maybeSingle(),
    supabase
      .from('candidate_matches')
      .select('*, requirements:requirement_id(*, organizations:client_org_id(id, name))')
      .eq('candidate_id', params.candidateId),
    queryRequirementsForScope(capabilities)
      .in('status', ['open', 'pending_approval', 'draft'])
      .order('created_at', { ascending: false })
      .limit(100),
    previewOrgId ? { requirements: [] } : fetch('/api/requirements/catalog')
      .then((r) => (r.ok ? r.json() : { requirements: [] }))
      .catch(() => ({ requirements: [] })),
  ]);

  if (matchesRes.error) throw matchesRes.error;

  const candidate = candRes.data as Candidate | null;
  const existingMatches = (matchesRes.data || []) as CandidateMatch[];
  const dbRequirements = (reqsRes.data || []) as Requirement[];
  const catalogRequirements = Array.isArray(catalogRes?.requirements)
    ? (catalogRes.requirements as Requirement[])
    : [];

  if (!candidate) {
    if (previewOrgId) return { data: [], count: 0 };
    const activeFallback = existingMatches.filter(
      (m) =>
        m.requirements &&
        !isRequirementSoftDeleted(m.requirements) &&
        m.requirements.status === 'open' &&
        (!capabilities || matchesVendorCapabilities(m.requirements, capabilities))
    );
    const sortedFallback = [...activeFallback].sort((a, b) => b.final_score - a.final_score);
    return {
      data: sortedFallback.slice(from, to),
      count: sortedFallback.length,
    };
  }

  const existingByReqId = new Map<string, CandidateMatch>();
  for (const m of existingMatches) {
    existingByReqId.set(m.requirement_id, m);
  }

  // Merge active requirements from DB and backend catalog, strictly excluding soft-deleted or closed/merged records
  const rawActiveReqs: Requirement[] = [];
  const seenIds = new Set<string>();
  for (const r of [...dbRequirements, ...catalogRequirements]) {
    if (!r || !r.id || seenIds.has(r.id)) continue;
    if (capabilities && !matchesVendorCapabilities(r, capabilities)) continue;
    if (isRequirementSoftDeleted(r)) continue;
    if (r.status !== 'open') continue;
    const notesStr = String((r as unknown as Record<string, unknown>).notes || '');
    if (notesStr.includes('__HIRENEST_DELETED_META__:')) continue;
    seenIds.add(r.id);
    rawActiveReqs.push(r);
  }

  // Deduplicate by title + location + work mode (ignoring client org) so the same
  // position mapped to different orgs doesn't repeat in the candidate's match list
  const canonicalByGroupKey = new Map<string, Requirement>();
  const sortedForDedupe = [...rawActiveReqs].sort((a, b) => {
    if (a.status === 'open' && b.status !== 'open') return -1;
    if (b.status === 'open' && a.status !== 'open') return 1;
    const aSkills = Array.isArray(a.skills) ? a.skills.length : 0;
    const bSkills = Array.isArray(b.skills) ? b.skills.length : 0;
    if (bSkills !== aSkills) return bSkills - aSkills;
    return (a.created_at || '').localeCompare(b.created_at || '');
  });

  for (const req of sortedForDedupe) {
    const normTitle = (req.title || '').toLowerCase().trim().replace(/\s+/g, ' ');
    const normLocation = (req.location || '').toLowerCase().trim().replace(/\s+/g, ' ');
    const normWorkMode = (req.work_mode || 'hybrid').toLowerCase().trim();
    const groupKey = `${normTitle}||${normLocation}||${normWorkMode}`;
    if (!canonicalByGroupKey.has(groupKey)) {
      canonicalByGroupKey.set(groupKey, req);
    }
  }

  const enrichedMatches: CandidateMatch[] = [];
  for (const req of canonicalByGroupKey.values()) {
    const existing = existingByReqId.get(req.id);
    const fineTuned = computeFineTunedCandidateMatch(req, candidate, existing);

    enrichedMatches.push({
      id: existing?.id || `${req.id}_${candidate.id}`,
      requirement_id: req.id,
      candidate_id: candidate.id,
      computed_score: fineTuned.computed_score,
      skill_score: fineTuned.skill_score,
      experience_score: fineTuned.experience_score,
      domain_score: fineTuned.domain_score,
      seniority_score: fineTuned.seniority_score,
      override_score: existing?.override_score ?? null,
      final_score: fineTuned.final_score,
      matched_skills: fineTuned.matched_skills,
      unproven_skills: fineTuned.unproven_skills,
      experience_note: fineTuned.experience_note,
      evidence: {
        ...(existing?.evidence || {}),
        engine: 'v2.2-4d-weighted',
        formula: '0.40*S + 0.25*E + 0.20*D + 0.15*N',
        skill_score: fineTuned.skill_score,
        experience_score: fineTuned.experience_score,
        domain_score: fineTuned.domain_score,
        seniority_score: fineTuned.seniority_score,
        dimensions: fineTuned.dimensions,
      },
      engine_version: 'v2.2-4d-weighted',
      calculated_at: existing?.calculated_at || new Date().toISOString(),
      override_reason: existing?.override_reason ?? null,
      overridden_by: existing?.overridden_by ?? null,
      overridden_at: existing?.overridden_at ?? null,
      candidates: candidate,
      requirements: req,
    });
  }

  // Only surface genuine matches: >= 70% overall AND at least one skill proven by the
  // resume/profile against the JD. Anything lower is noise and is hidden.
  const MIN_MATCH_SCORE = 70;
  const qualified = enrichedMatches.filter(
    (m) => m.final_score >= MIN_MATCH_SCORE && (m.matched_skills?.length ?? 0) > 0
  );

  qualified.sort((a, b) => {
    if (b.final_score !== a.final_score) return b.final_score - a.final_score;
    if (b.skill_score !== a.skill_score) return b.skill_score - a.skill_score;
    return b.experience_score - a.experience_score;
  });

  return {
    data: qualified.slice(from, to),
    count: qualified.length,
  };
}

// HQ-only match RPCs
export async function overrideMatchScore(params: {
  p_requirement_id: string;
  p_candidate_id: string;
  p_score: number | null;
  p_reason: string;
}): Promise<void> {
  const { error } = await supabase.rpc('override_match', params);
  if (error) throw error;
}

export async function recomputeRequirementMatches(requirementId: string): Promise<void> {
  // First normalize any compound skill paragraphs on the requirement into atomic skills
  const { data: reqData } = await supabase
    .from('requirements')
    .select('id, skills')
    .eq('id', requirementId)
    .maybeSingle();

  if (reqData && Array.isArray(reqData.skills)) {
    const atomic = decomposeCompoundSkills(reqData.skills);
    if (atomic.length > 0 && JSON.stringify(atomic) !== JSON.stringify(reqData.skills)) {
      await supabase
        .from('requirements')
        .update({ skills: atomic })
        .eq('id', requirementId);
    }
  }

  const { error } = await supabase.rpc('recompute_matches', {
    p_requirement_id: requirementId,
  });
  if (error) {
    // Even if RPC warns/errors (e.g. requirement still in draft), fetchMatchesForRequirement
    // computes and populates fine-tuned matches for all candidates.
    console.warn('recompute_matches RPC notice:', error.message);
  }

  // Trigger fine-tuned match calculation & sync
  await fetchMatchesForRequirement({ requirementId, page: 1, pageSize: 100 });
}
