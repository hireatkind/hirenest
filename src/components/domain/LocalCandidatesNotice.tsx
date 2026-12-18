import { MapPin } from 'lucide-react';
import { parseRequirementMeta } from '../../lib/enterpriseLifecycle';
import type { Requirement } from '../../types/db';

export function LocalCandidatesNotice({
  requirement,
}: {
  requirement: Pick<Requirement, 'currency' | 'location'> | null | undefined;
}) {
  if (!requirement || !parseRequirementMeta(requirement.currency).localCandidatesOnly) return null;

  return (
    <aside className="space-y-2 rounded-[8px] border border-[var(--status-warning-dot)] bg-[var(--status-warning-bg)] p-3.5 text-[13px] text-[var(--text-primary)]">
      <div className="flex items-center gap-2 font-semibold text-[var(--status-warning)]">
        <MapPin aria-hidden="true" className="h-4 w-4 shrink-0" />
        Local candidates only
      </div>
      <p><strong>Location:</strong> {requirement.location}</p>
      <p>The client requires candidates who are currently based in this location.</p>
      <ul className="list-disc space-y-1 pl-5">
        <li>Submit only locally available candidates.</li>
        <li>Get the client’s approval before submitting a candidate based outside this location.</li>
        <li>Verify the candidate’s current location before submitting.</li>
      </ul>
      <p className="text-[var(--text-secondary)]">This instruction applies to all vendors sourcing for this requirement.</p>
    </aside>
  );
}
