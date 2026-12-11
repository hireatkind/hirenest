import React from 'react';
import { useQuery } from '@tanstack/react-query';
import { fetchSharedFteEmployment } from '../../api/submissions';
import { formatLocalDate } from '../../lib/format';
import { NOTICE_OPTIONS } from '../../lib/onboarding';
import type { Submission } from '../../types/db';

export function ClientSubmissionSummary({ submission, clientOrgId }: {
  submission: Submission;
  clientOrgId: string;
}) {
  const candidate = submission.candidates;
  const { data: employment, isPending, isError } = useQuery({
    queryKey: ['shared-fte-employment', clientOrgId, submission.id],
    queryFn: () => fetchSharedFteEmployment(submission.id, clientOrgId),
  });

  const currencyAmount = (amount: number | null | undefined) =>
    amount != null && employment ? `${employment.currency} ${amount.toLocaleString('en-IN')}` : null;
  const notice = candidate?.notice_period_days != null
    ? `${candidate.notice_period_days} days`
    : NOTICE_OPTIONS.find((option) => option.value === employment?.notice_period)?.label;
  const details = [
    ['Profile submission date', formatLocalDate(submission.shared_with_client_at)],
    ['Position', submission.requirements?.title],
    ['Candidate name', candidate?.full_name],
    ['Mobile', 'Managed by HireNest'],
    ['Email', 'Managed by HireNest'],
    ['Current / last company', employment?.current_company],
    ['Total experience (years)', candidate?.total_experience_years],
    ['Relevant experience (years)', candidate?.relevant_experience_years],
    ['Current annual CTC', currencyAmount(employment?.current_ctc)],
    ['Expected annual CTC', currencyAmount(employment?.expected_ctc)],
    ['Notice period', notice],
    ['Last working day', employment?.last_working_day ? formatLocalDate(employment.last_working_day) : null],
    ['Current location', candidate?.location],
    ['Preferred location', candidate?.preferred_location],
  ] as const;

  return <section aria-label="Submitted profile" className="rounded-lg border border-[var(--border)] p-4">
    <h3 className="mb-3 text-sm font-semibold">Submitted profile</h3>
    {isPending && <p className="mb-3 text-xs text-[var(--text-secondary)]">Loading employment details…</p>}
    {isError && <p className="mb-3 text-xs text-[var(--text-secondary)]">Employment details could not be loaded.</p>}
    <dl className="grid grid-cols-2 gap-3 text-sm sm:grid-cols-3">
      {details.map(([label, value]) => <div key={label} className="min-w-0">
        <dt className="text-xs text-[var(--text-secondary)]">{label}</dt>
        <dd className="break-words">{value ?? '—'}</dd>
      </div>)}
    </dl>
  </section>;
}
