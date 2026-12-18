import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildSubmissionValidationRecord, clarificationRequestInstructions, isCurrentSubmissionMatch } from '../src/lib/recruiterValidation.ts';
import { getAllowedTransitions } from '../src/api/submissions.ts';
import { withSavedResumeExtraction } from '../src/lib/resumeMatch.ts';

test('resume storage failure falls back to evidence from the same uploaded version', async () => {
  const document = {
    version_number: 3, sha256: '3'.repeat(64), storage_path: 'candidate/v3.pdf',
    parsed_claims: { parseSource: 'ai_and_document', skills: ['Java'], current_title: 'Engineer' },
  };
  const failedDownload = async () => { throw new Error('Download timed out'); };
  const match = await withSavedResumeExtraction(document, failedDownload);
  assert.equal(match.version, 3);
  assert.equal(match.hash, document.sha256);
  assert.deepEqual(match.skills, ['Java']);
  assert.equal(match.usesSavedExtractionOnly, true);
  await assert.rejects(withSavedResumeExtraction({ ...document, parsed_claims: {} }, failedDownload), /Download timed out/);
});

test('HQ can update pipeline status while resume matching is unavailable', () => {
  for (const role of ['admin', 'recruiter']) {
    assert.deepEqual(getAllowedTransitions('recruiter_review', role, false), ['rejected', 'withdrawn']);
    assert.deepEqual(getAllowedTransitions('recruiter_review', role, true), ['client_review', 'rejected', 'withdrawn']);
    assert.deepEqual(getAllowedTransitions('client_review', role, false), ['interviewing', 'rejected', 'withdrawn']);
  }
  assert.deepEqual(getAllowedTransitions('recruiter_review', 'vendor_admin', false), []);
});

test('latest resume replaces older evidence, gaps, cached score and version', () => {
  const submission = {
    id: 'submission', candidate_id: 'candidate', requirement_id: 'requirement',
    stage: 'recruiter_review', is_valid: true, source: 'vendor', vendor_org_id: 'vendor',
    created_at: '2026-12-15T07:00:00Z', updated_at: '2026-12-15T07:00:00Z',
    requirements: { id: 'requirement', title: 'Data Engineer', skills: ['Python', 'SQL', 'Apache Spark'], min_experience: 5 },
    candidates: { id: 'candidate', full_name: 'Synthetic candidate', current_title: 'Data Engineer',
      skills: ['Python'], summary: 'Python automation', parsed_data: { skills: ['Python'] },
      resume_path: 'candidate/v1.pdf', resume_hash: '1'.repeat(64), total_experience_years: 5 },
  };
  const v1 = buildSubmissionValidationRecord(submission);
  const v2 = buildSubmissionValidationRecord(submission, v1, {
    version: 2, hash: '2'.repeat(64), path: 'candidate/v2.pdf', title: 'Data Engineer',
    skills: ['Python'], summary: '', text: '', location: null, years: 6,
  });
  const python = v2.matchSummary.skills.find(skill => skill.skill === 'Python');
  python.status = 'recruiter_verified';
  python.verifiedBy = 'A recruiter for v2';
  v2.matchSummary.jdMatchPercentage = 99;
  v2.followUp.status = 'pending_vendor';

  const v3 = buildSubmissionValidationRecord(submission, v2, {
    version: 3, hash: '3'.repeat(64), path: 'candidate/v3.pdf', title: 'Data Engineer',
    skills: ['SQL'], summary: '', text: 'Built daily pipelines with Apache Spark and SQL.',
    location: null, years: 6,
  });
  assert.equal(v3.resume_version_used, 'v3');
  assert.equal(v3.matchSummary.resumeHashPrefix, '3333333333');
  assert.notEqual(v3.matchSummary.jdMatchPercentage, 99);
  assert.deepEqual(v3.matchSummary.skills.map(({ skill, status }) => [skill, status]), [
    ['Python', 'not_found'], ['SQL', 'matched'], ['Apache Spark', 'matched'],
  ]);
  assert.deepEqual(v3.followUp.targetSkills, ['Python']);
  assert.equal(submission.candidates.resume_path, 'candidate/v1.pdf');
});

test('vendor resume requests include the upload path and latest-version policy', () => {
  const followUp = { routeType: 'vendor', requestType: 'updated_resume', recruiterInstructions: 'Please include project evidence.' };
  const text = clarificationRequestInstructions(followUp);
  assert.match(text, /^Please include project evidence/);
  assert.match(text, /Candidates.*Upload new version/);
  assert.match(text, /latest uploaded resume version/);
  assert.equal(clarificationRequestInstructions({ ...followUp, requestType: 'skill_clarification' }),
    'Please include project evidence.');
});

test('skills split across resume lines count in both the score and evidence', () => {
  const submission = {
    id: 'submission', candidate_id: 'candidate', requirement_id: 'requirement',
    stage: 'recruiter_review', is_valid: true, source: 'vendor',
    requirements: { id: 'requirement', title: 'Operations Manager',
      skills: ['Clinical Operations', 'Site Monitoring', 'Protocol Compliance'], min_experience: 5 },
    candidates: { id: 'candidate', full_name: 'Synthetic candidate', skills: ['SQL'] },
  };
  const resume = {
    version: 2, hash: '2'.repeat(64), path: 'candidate/v2.pdf', title: 'Operations Manager',
    skills: [], summary: '', location: null, years: 6,
    text: 'Led Clinical\nOperations, Site\nMonitoring and Protocol\nCompliance.',
  };

  const scored = buildSubmissionValidationRecord(submission, null, resume).matchSummary;
  assert.deepEqual(scored.skills.map(({ status }) => status), ['matched', 'matched', 'matched']);
  assert.ok(scored.jdMatchPercentage > 25);
  assert.equal(scored.resumeVersion, 'v2');
});

test('same resume keeps recruiter-reviewed evidence and score, with real experience bounds', () => {
  const submission = {
    id: 'submission', candidate_id: 'candidate', requirement_id: 'requirement', stage: 'recruiter_review',
    requirements: {
      id: 'requirement', title: 'Delivery Director', skills: ['Stakeholder Management', 'Business Development', 'Cybersecurity'],
      min_experience: 15, max_experience: null, updated_at: '2026-12-15T07:00:00Z',
    },
    candidates: { id: 'candidate', full_name: 'Synthetic candidate', total_experience_years: 15 },
    is_valid: true, created_at: '2026-12-15T07:00:00Z',
  };
  const resume = {
    version: 1, hash: '1'.repeat(64), path: 'candidate/v1.pdf', title: 'Delivery Director',
    skills: ['Stakeholder Management'], summary: '', text: '', location: null, years: 15,
  };
  const initial = buildSubmissionValidationRecord(submission, null, resume);
  initial.matchSummary.resumeVersion = 'v1.0';
  initial.matchSummary.skills.forEach((skill) => {
    if (skill.status !== 'matched') {
      skill.status = 'recruiter_verified';
      skill.verifiedBy = 'Recruiter';
    }
  });
  const reviewed = buildSubmissionValidationRecord(submission, initial, resume);
  assert.equal(reviewed.matchSummary.experienceScore, 100);
  assert.equal(reviewed.matchSummary.experienceCheck.passed, true);
  assert.match(reviewed.matchSummary.experienceCheck.summary, /15\+ yrs required/);
  assert.doesNotMatch(reviewed.matchSummary.experienceCheck.summary, /exceeds|–20/);
  assert.equal(reviewed.matchSummary.skillScore, 100);
  assert.ok(reviewed.jd_match_percentage > initial.jd_match_percentage);
  assert.equal(reviewed.jd_match_percentage, reviewed.matchSummary.jdMatchPercentage);
  assert.equal(buildSubmissionValidationRecord(submission, reviewed, resume).jd_match_percentage, reviewed.jd_match_percentage);

  const revision = { version_number: 1, sha256: resume.hash, review_status: 'pending' };
  assert.equal(isCurrentSubmissionMatch(reviewed.matchSummary, submission, revision), true);
  assert.equal(isCurrentSubmissionMatch(reviewed.matchSummary, submission, { ...revision, version_number: 2 }), false);
  assert.equal(isCurrentSubmissionMatch(reviewed.matchSummary, submission, { ...revision, review_status: 'rejected' }), false);
  const edited = { ...submission, requirements: { ...submission.requirements, min_experience: 10, max_experience: 14,
    updated_at: '2026-12-15T08:00:00Z' } };
  assert.equal(isCurrentSubmissionMatch(reviewed.matchSummary, edited, revision), false);
  const aboveRange = buildSubmissionValidationRecord(edited, reviewed, resume);
  assert.equal(aboveRange.matchSummary.experienceCheck.passed, false);
  assert.match(aboveRange.matchSummary.experienceCheck.summary, /10–14 yrs required.*exceeds 14.0/);
});
