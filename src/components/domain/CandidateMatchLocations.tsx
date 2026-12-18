import type { Candidate } from '../../types/db';

export function CandidateMatchLocations({
  candidate,
}: {
  candidate?: Pick<Candidate, 'location' | 'preferred_location'> | null;
}) {
  const currentLocation = candidate?.location?.trim();
  const preferredLocation = candidate?.preferred_location?.trim();
  return (
    <div className="flex flex-wrap gap-x-4 gap-y-1 text-[12px] text-[var(--text-secondary)]">
      <span>{currentLocation ? `Currently based in ${currentLocation}` : 'Current location unavailable'}</span>
      {preferredLocation && <span>Preferred location {preferredLocation}</span>}
    </div>
  );
}
