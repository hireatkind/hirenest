import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildSubmissionValidationRecord, clarificationRequestInstructions } from '../src/lib/recruiterValidation.ts';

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
