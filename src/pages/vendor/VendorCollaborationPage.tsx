import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useAuth } from '../../auth/AuthProvider';
import { getAuthHeaders } from '../../api/subscriptions';
import { supabase } from '../../lib/supabase';
import { mapSupabaseError } from '../../lib/errors';
import { formatLocalDateTime } from '../../lib/format';
import { Badge, Button, Dialog, ErrorState, Input, PageHeader, Select, TableSkeleton } from '../../components/ui/kit';

type Proposal = {
  id: string;
  requirement_title: string;
  partner_name: string;
  created_at: string;
  owned_candidate_name: string | null;
  experience_band: string | null;
  access_requested_at: string | null;
  consent_at: string | null;
  approved_at: string | null;
  closed_at: string | null;
  can_reveal: boolean;
};

type Profile = {
  full_name: string;
  current_title: string | null;
  location: string | null;
  experience_years: number | null;
  skills: string[];
  resume_available: boolean;
};

type Options = {
  candidates: { id: string; full_name: string }[];
  requirements: { id: string; title: string; organization: string }[];
};

type Action = 'request_access' | 'record_consent' | 'approve_access' | 'close';

function proposalStatus(item: Proposal) {
  if (item.closed_at) return 'Closed';
  if (item.can_reveal) return 'Access approved';
  if (item.approved_at) return 'Access unavailable';
  if (item.consent_at) return 'Consent recorded';
  if (item.access_requested_at) return 'Access requested';
  return 'Masked proposal';
}

export function VendorCollaborationPage() {
  const { profile, isImpersonating } = useAuth();
  const queryClient = useQueryClient();
  const [incoming, setIncoming] = useState(true);
  const [page, setPage] = useState(1);
  const [proposing, setProposing] = useState(false);
  const [candidateSearch, setCandidateSearch] = useState('');
  const [requirementSearch, setRequirementSearch] = useState('');
  const [candidateId, setCandidateId] = useState('');
  const [requirementId, setRequirementId] = useState('');
  const [consentId, setConsentId] = useState<string | null>(null);
  const [consentDate, setConsentDate] = useState('');
  const [consentReference, setConsentReference] = useState('');
  const [consentConfirmed, setConsentConfirmed] = useState(false);
  const [closing, setClosing] = useState<string | null>(null);
  const [openProfileId, setOpenProfileId] = useState<string | null>(null);
  const [downloading, setDownloading] = useState(false);
  const [message, setMessage] = useState('');
  const workspaceKey = ['vendor-collaboration', profile?.id, profile?.org_id];
  const enabled = Boolean(profile?.id && profile.org_id && !isImpersonating);

  const proposals = useQuery({
    queryKey: [...workspaceKey, 'proposals', incoming, page],
    enabled,
    refetchInterval: 15_000,
    queryFn: async () => {
      const { data, error } = await supabase.rpc('list_vendor_collaborations', { p_incoming: incoming, p_page: page });
      if (error) throw error;
      return data as Proposal[];
    },
  });
  const options = useQuery({
    queryKey: [...workspaceKey, 'options', candidateSearch, requirementSearch],
    enabled: enabled && proposing,
    queryFn: async () => {
      const { data, error } = await supabase.rpc('vendor_collaboration_options', {
        p_candidate_search: candidateSearch, p_requirement_search: requirementSearch,
      });
      if (error) throw error;
      return data as Options;
    },
  });
  const openProposal = incoming ? proposals.data?.find((item) => item.id === openProfileId && item.can_reveal) : undefined;
  const details = useQuery({
    queryKey: [...workspaceKey, 'profile', openProposal?.id],
    enabled: enabled && Boolean(openProposal),
    gcTime: 0,
    refetchInterval: 15_000,
    queryFn: async () => {
      const { data, error } = await supabase.rpc('get_vendor_collaboration_profile', { p_id: openProposal!.id });
      if (error) throw error;
      return data as Profile | null;
    },
  });
  const update = useMutation({
    mutationFn: async ({ id, action }: { id: string; action: Action }) => {
      const { error } = await supabase.rpc('update_vendor_collaboration', {
        p_id: id, p_action: action,
        p_consent_reference: action === 'record_consent' ? consentReference.trim() : null,
        p_consent_confirmed_on: action === 'record_consent' ? consentDate : null,
      });
      if (error) throw error;
    },
    onSuccess: async () => {
      setConsentId(null);
      setClosing(null);
      await queryClient.invalidateQueries({ queryKey: workspaceKey });
    },
    onError: (error) => setMessage(mapSupabaseError(error)),
  });
  const propose = useMutation({
    mutationFn: async () => {
      const { error } = await supabase.rpc('propose_vendor_collaboration', {
        p_candidate_id: candidateId, p_requirement_id: requirementId,
      });
      if (error) throw error;
    },
    onSuccess: async () => {
      setProposing(false);
      setIncoming(false);
      setPage(1);
      setMessage('');
      await queryClient.invalidateQueries({ queryKey: workspaceKey });
    },
    onError: (error) => setMessage(mapSupabaseError(error)),
  });

  function act(id: string, action: Action) {
    setMessage('');
    update.mutate({ id, action });
  }

  async function downloadResume(id: string) {
    setDownloading(true);
    setMessage('');
    try {
      const response = await fetch(`/api/vendor/collaboration/${encodeURIComponent(id)}/resume`, {
        headers: await getAuthHeaders(), cache: 'no-store',
      });
      if (!response.ok) {
        const error = await response.json().catch(() => null);
        throw new Error(error?.error || 'Could not download the résumé.');
      }
      const url = URL.createObjectURL(await response.blob());
      const link = document.createElement('a');
      link.href = url;
      link.download = response.headers.get('Content-Disposition')?.match(/filename="(candidate-resume\.(?:pdf|docx?))"/i)?.[1]
        || 'candidate-resume';
      link.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (error) {
      setMessage(mapSupabaseError(error));
    } finally {
      setDownloading(false);
    }
  }

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <PageHeader title="Vendor collaboration"
          description="Propose candidates for shared partner requirements and review masked proposals for your own requirements." />
        {enabled && <Button onClick={() => {
          setMessage(''); setCandidateId(''); setRequirementId(''); setCandidateSearch(''); setRequirementSearch(''); setProposing(true);
        }}>New proposal</Button>}
      </div>
      {!enabled ? <p>Sign in as an active vendor team member to use collaboration.</p> : (
        <>
          <div className="flex gap-2" aria-label="Proposal direction">
            {[true, false].map((direction) => <Button key={String(direction)} size="sm"
              variant={incoming === direction ? 'primary' : 'outline'} aria-pressed={incoming === direction}
              onClick={() => { setIncoming(direction); setPage(1); setOpenProfileId(null); setMessage(''); }}>
              {direction ? 'Received proposals' : 'Sent proposals'}
            </Button>)}
          </div>
          {message && !proposing && !consentId && !closing && !openProposal && <p role="alert">{message}</p>}
          {proposals.isPending ? <TableSkeleton rows={4} cols={3} /> : proposals.isError ? (
            <ErrorState message={mapSupabaseError(proposals.error)} onRetry={() => void proposals.refetch()} />
          ) : proposals.data?.length === 0 ? (
            <p className="rounded-lg border border-[var(--border)] p-4">No {incoming ? 'received' : 'sent'} proposals yet.</p>
          ) : proposals.data?.slice(0, 20).map((item) => (
            <article key={item.id} className="space-y-2 rounded-lg border border-[var(--border)] bg-[var(--surface)] p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="font-semibold">{incoming ? 'Masked candidate' : item.owned_candidate_name || 'Candidate proposal'}</h2>
                <Badge tone={item.can_reveal ? 'success' : 'slate'}>{proposalStatus(item)}</Badge>
              </div>
              <p className="text-sm">{item.requirement_title} · {item.partner_name}</p>
              <p className="text-sm text-[var(--text-secondary)]">
                {item.experience_band ? `${item.experience_band} · ` : ''}{formatLocalDateTime(item.created_at)}
              </p>
              {!item.closed_at && <div className="flex flex-wrap gap-2">
                {incoming && !item.access_requested_at && <Button size="sm" disabled={update.isPending}
                  onClick={() => act(item.id, 'request_access')}>Request candidate access</Button>}
                {incoming && item.can_reveal && <Button size="sm" onClick={() => {
                  setMessage(''); setOpenProfileId(item.id);
                }}>View candidate details</Button>}
                {!incoming && item.access_requested_at && !item.approved_at && item.owned_candidate_name &&
                  <Button size="sm" disabled={update.isPending} onClick={() => {
                    setMessage(''); setConsentReference(''); setConsentDate(''); setConsentConfirmed(false); setConsentId(item.id);
                  }}>{item.consent_at ? 'Update consent record' : 'Record candidate consent'}</Button>}
                {!incoming && item.consent_at && !item.approved_at && item.owned_candidate_name &&
                  <Button size="sm" disabled={update.isPending} onClick={() => act(item.id, 'approve_access')}>
                    Approve candidate access
                  </Button>}
                <Button size="sm" variant="outline" disabled={update.isPending}
                  onClick={() => { setMessage(''); setClosing(item.id); }}>Close collaboration</Button>
              </div>}
            </article>
          ))}
          {(page > 1 || (proposals.data?.length ?? 0) > 20) && <div className="flex justify-end gap-2">
            <Button variant="outline" disabled={page === 1} onClick={() => setPage(page - 1)}>Previous</Button>
            <Button variant="outline" disabled={(proposals.data?.length ?? 0) <= 20} onClick={() => setPage(page + 1)}>Next</Button>
          </div>}
        </>
      )}

      <Dialog open={enabled && proposing} onClose={() => { if (!propose.isPending) setProposing(false); }}
        title="Send a masked proposal">
        <form className="space-y-3" onSubmit={(event) => { event.preventDefault(); if (!propose.isPending) propose.mutate(); }}>
          <Input label="Search your candidates" value={candidateSearch} onChange={(event) => {
            setCandidateSearch(event.target.value); setCandidateId('');
          }} />
          <Select label="Candidate" value={candidateId} required onChange={(event) => setCandidateId(event.target.value)}
            options={[{ value: '', label: 'Choose a candidate' }, ...(options.data?.candidates ?? []).map((candidate) => (
              { value: candidate.id, label: candidate.full_name }
            ))]} />
          <Input label="Search shared partner requirements" value={requirementSearch} onChange={(event) => {
            setRequirementSearch(event.target.value); setRequirementId('');
          }} />
          <Select label="Requirement" value={requirementId} required onChange={(event) => setRequirementId(event.target.value)}
            options={[{ value: '', label: 'Choose an open requirement' }, ...(options.data?.requirements ?? []).map((requirement) => (
              { value: requirement.id, label: `${requirement.title} · ${requirement.organization}` }
            ))]} />
          {options.isError && <p role="alert">{mapSupabaseError(options.error)}</p>}
          {message && <p role="alert">{message}</p>}
          <Button type="submit" loading={propose.isPending} disabled={!candidateId || !requirementId}>Send masked proposal</Button>
        </form>
      </Dialog>

      <Dialog open={enabled && Boolean(consentId)} onClose={() => { if (!update.isPending) setConsentId(null); }}
        title="Record candidate consent">
        <form className="space-y-3" onSubmit={(event) => {
          event.preventDefault();
          if (consentId && consentConfirmed && !update.isPending) act(consentId, 'record_consent');
        }}>
          <Input type="date" label="Date the candidate agreed" required value={consentDate} onChange={(event) => setConsentDate(event.target.value)} />
          <Input label="Consent evidence reference" required minLength={3} maxLength={500}
            hint="Enter the reference for the documented consent."
            value={consentReference} onChange={(event) => setConsentReference(event.target.value)} />
          <label className="flex items-start gap-2 text-sm">
            <input type="checkbox" required checked={consentConfirmed} onChange={(event) => setConsentConfirmed(event.target.checked)} />
            The candidate agreed to share their profile and current résumé with this agency for this requirement.
          </label>
          {message && <p role="alert">{message}</p>}
          <Button type="submit" loading={update.isPending}>Save consent</Button>
        </form>
      </Dialog>

      <Dialog open={enabled && Boolean(closing)} onClose={() => { if (!update.isPending) setClosing(null); }}
        title="Close collaboration?" description="Closing ends the receiving agency’s access to the candidate profile and résumé.">
        {message && <p role="alert" className="mb-3">{message}</p>}
        <Button variant="danger" loading={update.isPending} onClick={() => { if (closing) act(closing, 'close'); }}>Close collaboration</Button>
      </Dialog>

      <Dialog open={enabled && Boolean(openProfileId)} onClose={() => setOpenProfileId(null)} title="Candidate details">
        {!openProposal ? <p>Candidate access is unavailable.</p> : details.isError ? (
          <p role="alert">{mapSupabaseError(details.error)}</p>
        ) : details.isPending ? <p role="status">Loading candidate details…</p> : details.data ? (
          <div className="space-y-3">
            <h3 className="font-semibold">{details.data.full_name}</h3>
            <p>{[details.data.current_title, details.data.location, details.data.experience_years == null
              ? null : `${details.data.experience_years} years`].filter(Boolean).join(' · ')}</p>
            {details.data.skills.length > 0 && <p className="text-sm">{details.data.skills.join(', ')}</p>}
            {openProposal && details.data.resume_available &&
              <Button loading={downloading} onClick={() => void downloadResume(openProposal.id)}>Download approved résumé</Button>}
            {message && <p role="alert">{message}</p>}
          </div>
        ) : <p>Candidate access is unavailable.</p>}
      </Dialog>
    </div>
  );
}
