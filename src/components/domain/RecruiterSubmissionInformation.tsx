import { formatLocalDateTime } from '../../lib/format';
import type { RecruiterSubmissionInformation as SavedInformation, Submission } from '../../types/db';

export function RecruiterSubmissionInformation({
  submission,
  information,
  loading,
  failed,
}: {
  submission: Submission;
  information?: SavedInformation | null;
  loading: boolean;
  failed: boolean;
}) {
  const years = (value?: number | null) => value == null ? 'Not recorded' : `${value} years`;
  const notes = information ? information.notes : submission.notes;
  const organisation = information ? information.submitter_organization : submission.organizations?.name;
  const person = information?.submitter_name ?? (submission.source === 'direct' ? submission.candidates?.full_name : null);
  const submittedBy = [organisation, person].filter(Boolean).join(' · ') || 'Not recorded';
  const reference = `HN-${submission.requirement_id.replace(/-/g, '').slice(0, 6).toUpperCase()}`;
  const facts = [
    ['Total experience', years(information?.total_experience_years)],
    ['Relevant experience', years(information?.relevant_experience_years)],
    ['Current location', information?.current_location ?? 'Not recorded'],
    ['Preferred location', information?.preferred_location ?? 'Not recorded'],
    ['Submitted by', submittedBy],
    ['Submitted on', formatLocalDateTime(information?.submitted_at ?? submission.created_at)],
    ['Requirement reference ID', reference],
  ];

  return (
    <section className="space-y-3 rounded-lg border border-[var(--border)] p-3.5 text-sm">
      <h3 className="font-semibold">Submission-specific information</h3>
      {loading && <p role="status" className="text-[var(--text-secondary)]">Loading submission details…</p>}
      {failed && <p role="status" className="text-[var(--text-secondary)]">Some submission details are temporarily unavailable.</p>}
      <dl className="grid gap-2 sm:grid-cols-2">
        {facts.map(([label, value]) => <div key={label} className="min-w-0">
          <dt className="text-[12px] text-[var(--text-secondary)]">{label}</dt>
          <dd className="break-words">{value}</dd>
        </div>)}
      </dl>
      <div className="space-y-1 border-t border-[var(--border)] pt-3">
        <h3 className="font-semibold">Submission notes</h3>
        <p className="whitespace-pre-wrap break-words">{notes?.trim() ? notes : 'No notes provided.'}</p>
      </div>
    </section>
  );
}
