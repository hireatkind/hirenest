import { useState, type FormEvent } from 'react';
import type { Candidate, SubmissionInformation } from '../../types/db';
import { Input } from '../ui/kit';

type LocationProfile = Pick<Candidate, 'total_experience_years' | 'location'> & {
  preferred_location?: string | null;
};

export function SubmissionInformationFields({
  id,
  candidate,
  requirementLocation,
  disabled,
  onSubmit,
}: {
  id: string;
  candidate?: LocationProfile | null;
  requirementLocation?: string | null;
  disabled?: boolean;
  onSubmit: (information: SubmissionInformation) => Promise<void>;
}) {
  const [error, setError] = useState<string | null>(null);

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (disabled) return;
    const fields = new FormData(event.currentTarget);
    const totalInput = String(fields.get('total') ?? '');
    const relevantInput = String(fields.get('relevant') ?? '');
    const total = Number(totalInput);
    const relevant = Number(relevantInput);
    const current = String(fields.get('current') || '').trim();
    const preferred = String(fields.get('preferred') || '').trim();
    if (!current || !preferred) {
      setError('Enter current and preferred locations.');
      return;
    }
    if (!totalInput || !relevantInput || !Number.isFinite(total) || !Number.isFinite(relevant)) {
      setError('Enter total and relevant experience in years.');
      return;
    }
    if (relevant > total) {
      setError('Relevant experience cannot exceed total experience.');
      return;
    }
    setError(null);
    void onSubmit({
      total_experience_years: total,
      relevant_experience_years: relevant,
      current_location: current,
      preferred_location: preferred,
    });
  }

  return (
    <form id={id} onSubmit={submit} onChange={() => setError(null)}>
      <fieldset disabled={disabled} className="space-y-2">
        <legend className="mb-2 text-sm font-semibold">Submission-specific information</legend>
        <div className="grid gap-3 sm:grid-cols-2">
          <Input name="total" label="Total experience (years)" type="number" min="0" max="100" step="any"
            required defaultValue={candidate?.total_experience_years ?? ''} />
          <Input name="relevant" label="Relevant experience (years)" type="number" min="0" max="100" step="any"
            required hint="Experience relevant to this job." />
          <Input name="current" label="Current location" required maxLength={200}
            defaultValue={candidate?.location ?? ''} />
          <Input name="preferred" label="Preferred location" required maxLength={200}
            defaultValue={candidate?.preferred_location ?? ''}
            hint={requirementLocation ? `Location for this job · ${requirementLocation}` : 'Confirm the candidate’s preference for this job.'} />
        </div>
        {error && <p role="alert" className="text-sm text-[var(--status-danger)]">{error}</p>}
      </fieldset>
    </form>
  );
}
