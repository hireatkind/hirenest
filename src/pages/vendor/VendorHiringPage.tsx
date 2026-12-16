import { useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useAuth } from '../../auth/AuthProvider';
import type { CreateRequirementInput } from '../../api/requirements';
import { RequirementStatusBadge, StageBadge, SubmissionDirectionBadge } from '../../components/domain/DomainBadges';
import { RequirementFormModal } from '../../components/domain/RequirementFormModal';
import { VendorCommercialSummary } from '../../components/domain/VendorCommercialSummary';
import { Button, EmptyState, ErrorState, PageHeader, TableSkeleton } from '../../components/ui/kit';
import { supabase } from '../../lib/supabase';
import { formatLocalDateTime } from '../../lib/format';
import type { Requirement, SubmissionStage } from '../../types/db';

type HiringActivity = {
  requirements: Pick<Requirement, 'id' | 'title' | 'location' | 'status' | 'client_org_id' |
    'currency' | 'vendor_visible_budget' | 'vendor_charge_pct' | 'employment_type'>[];
  candidates: {
    id: string;
    candidate_name: string;
    current_title: string | null;
    location: string | null;
    total_experience_years: number | null;
    skills: string[];
    summary: string | null;
    requirement_title: string;
    stage: SubmissionStage;
    shared_with_client_at: string;
    direction: 'own_requirement';
    requirement_commission: Pick<Requirement, 'id' | 'client_org_id' | 'currency' |
      'vendor_visible_budget' | 'vendor_charge_pct' | 'employment_type'>;
  }[];
};

const PAGE_SIZE = 25;

function HiringPagination({ page, hasNextPage, onChange }: {
  page: number;
  hasNextPage: boolean;
  onChange: (page: number) => void;
}) {
  if (page === 1 && !hasNextPage) return null;
  return (
    <div className="flex justify-end gap-2">
      <Button size="sm" variant="outline" disabled={page === 1} onClick={() => onChange(page - 1)}>Previous</Button>
      <Button size="sm" variant="outline" disabled={!hasNextPage} onClick={() => onChange(page + 1)}>Next</Button>
    </div>
  );
}

export function VendorHiringPage({ trackerOnly = false }: { trackerOnly?: boolean }) {
  const { profile, vendorHiringRole, isImpersonating } = useAuth();
  const [searchParams, setSearchParams] = useSearchParams();
  const canPost = vendorHiringRole === 'client_manager' && !trackerOnly && !isImpersonating;
  const queryClient = useQueryClient();
  const [requirementsPage, setRequirementsPage] = useState(1);
  const [candidatesPage, setCandidatesPage] = useState(1);
  const [requestId, setRequestId] = useState<string | null>(() =>
    canPost && searchParams.get('new') === '1' ? crypto.randomUUID() : null
  );
  const queryKey = ['vendor-hiring', profile?.id, profile?.org_id, vendorHiringRole, isImpersonating];
  const hiring = useQuery({
    queryKey: [...queryKey, requirementsPage, candidatesPage],
    enabled: Boolean(profile?.org_id && vendorHiringRole),
    retry: false,
    refetchInterval: 15_000,
    queryFn: async ({ signal }): Promise<HiringActivity> => {
      const { data, error } = await supabase.rpc('get_vendor_workspace_hiring', {
        p_requirements_page: requirementsPage,
        p_candidates_page: candidatesPage,
        ...(isImpersonating ? { p_preview_org_id: profile?.org_id } : {}),
      }).abortSignal(signal);
      if (error) throw new Error(error.message);
      return data;
    },
  });

  if (!vendorHiringRole || !profile?.org_id) {
    return <EmptyState title="Dual access required" description="HireNest can enable dual access for your company." />;
  }

  function closeRequirement() {
    setRequestId(null);
    if (searchParams.has('new')) {
      setSearchParams(previous => {
        const next = new URLSearchParams(previous);
        next.delete('new');
        return next;
      }, { replace: true });
    }
  }

  async function postRequirement(input: CreateRequirementInput) {
    const { data, error } = await supabase.rpc('post_vendor_workspace_requirement', {
      p_request_id: requestId,
      p_fields: input,
    });
    if (error) throw new Error(error.message);
    return data as Requirement & { wasDuplicatePrevented?: boolean };
  }

  return (
    <div className="space-y-6">
      {!trackerOnly && (
        <PageHeader
          title="My hiring"
          description="Your company’s requirements and candidates HireNest has shared for review."
          actions={canPost && <Button onClick={() => setRequestId(crypto.randomUUID())}>New requirement</Button>}
        />
      )}

      {hiring.isPending && <TableSkeleton rows={5} cols={3} />}
      {hiring.isError && <ErrorState message={hiring.error.message} onRetry={() => void hiring.refetch()} />}
      {hiring.data && (
        <>
          {!trackerOnly && <section className="space-y-3">
            <h2 className="font-semibold">My requirements</h2>
            {hiring.data.requirements.length === 0 ? <EmptyState title="No requirements here yet" description="New requirements for your company appear here." /> : (
              <div className="overflow-x-auto border-t border-[var(--border)]">
                <table>
                  <thead><tr><th>Requirement</th><th>Location</th><th>Vendor commission</th><th>Status</th></tr></thead>
                  <tbody>
                    {hiring.data.requirements.slice(0, PAGE_SIZE).map(requirement => (
                      <tr key={requirement.id}>
                        <td className="font-medium">{requirement.title}</td>
                        <td>{requirement.location || '—'}</td>
                        <td><VendorCommercialSummary requirement={requirement} /></td>
                        <td><RequirementStatusBadge status={requirement.status} /></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            <HiringPagination page={requirementsPage} hasNextPage={hiring.data.requirements.length > PAGE_SIZE} onChange={setRequirementsPage} />
          </section>}

          <section className="space-y-3">
            <h2 className="font-semibold">Candidates shared for review</h2>
            {hiring.data.candidates.length === 0 ? <EmptyState title="No shared candidates here yet" description="Candidates appear once HireNest shares them for review." /> : (
              <div className="overflow-x-auto border-t border-[var(--border)]">
                <table>
                  <thead><tr><th>Candidate</th><th>Requirement</th><th>Direction</th><th>Stage</th><th>Shared</th></tr></thead>
                  <tbody>
                    {hiring.data.candidates.slice(0, PAGE_SIZE).map(candidate => (
                      <tr key={candidate.id}>
                        <td>
                          <details className="min-w-40 max-w-md">
                            <summary className="cursor-pointer font-medium">{candidate.candidate_name}</summary>
                            <div className="mt-1 space-y-1 text-xs text-[var(--text-secondary)]">
                              <p>
                                {[candidate.current_title, candidate.location, candidate.total_experience_years == null
                                  ? null : `${candidate.total_experience_years} yrs`].filter(Boolean).join(' · ')}
                              </p>
                              {candidate.skills?.length > 0 && <p>{candidate.skills.join(', ')}</p>}
                              {candidate.summary && <p className="whitespace-pre-wrap">{candidate.summary}</p>}
                            </div>
                          </details>
                        </td>
                        <td>
                          <div>{candidate.requirement_title}</div>
                          <VendorCommercialSummary requirement={candidate.requirement_commission} compact />
                        </td>
                        <td><SubmissionDirectionBadge direction={candidate.direction} /></td>
                        <td><StageBadge stage={candidate.stage} /></td>
                        <td>{formatLocalDateTime(candidate.shared_with_client_at)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            <HiringPagination page={candidatesPage} hasNextPage={hiring.data.candidates.length > PAGE_SIZE} onChange={setCandidatesPage} />
          </section>
        </>
      )}

      {canPost && requestId && (
        <RequirementFormModal
          open
          onClose={closeRequirement}
          onSaved={() => {
            setRequirementsPage(1);
            void queryClient.invalidateQueries({ queryKey });
          }}
          role="client_manager"
          userOrgId={profile.org_id}
          createAndPublish={postRequirement}
        />
      )}
    </div>
  );
}
