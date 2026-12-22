import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { ArrowLeft, ArrowUpRight, MapPin, Search } from 'lucide-react';
import { Link } from 'react-router-dom';
import { useAuth } from '../../auth/AuthProvider';
import { Badge, Button, EmptyState, ErrorState, Input, Select, TableSkeleton, Textarea } from '../../components/ui/kit';
import { mapSupabaseError } from '../../lib/errors';
import { supabase } from '../../lib/supabase';
import { MAX_TALENT_PROMPT_LENGTH, parseTalentPrompt, talentTermLabel, type TalentSearchCriteria } from '../../lib/talentPrompt';

type SearchResult = {
  id: string;
  full_name: string;
  current_title: string | null;
  location: string | null;
  total_experience_years: number | null;
  skills: string[];
  employment_type: string | null;
  notice_period: string | null;
  matched_terms: string[];
};

const examples = [
  'Find Java and Spring Boot developers in Bengaluru with at least 5 years of experience.',
  'Find a VP of Sales in Mumbai with fintech and enterprise sales experience.',
];
const pageSize = 20;

export function CandidatePromptSearchPage({ workspace }: { workspace: 'admin' | 'recruiter' | 'vendor' }) {
  const { profile, isImpersonating } = useAuth();
  const candidatePath = `/${workspace}/candidates`;
  const [prompt, setPrompt] = useState('');
  const [criteria, setCriteria] = useState<TalentSearchCriteria | null>(null);
  const [applied, setApplied] = useState<TalentSearchCriteria | null>(null);
  const [page, setPage] = useState(1);
  const [validation, setValidation] = useState('');

  const canSearch = Boolean(profile?.id && !isImpersonating);
  const results = useQuery({
    queryKey: ['candidate-prompt-search', workspace, profile?.id, profile?.org_id, profile?.role, applied, page],
    enabled: Boolean(applied && canSearch),
    gcTime: 0,
    queryFn: async () => {
      const terms = applied!;
      const { data, error } = await supabase.rpc('search_candidate_prompts', {
        p_terms: terms.terms,
        p_location: terms.location.trim() || null,
        p_min_years: terms.minYears,
        p_max_years: terms.maxYears,
        p_engagement: terms.engagement || null,
        p_immediate: terms.immediate,
        p_page: page,
      });
      if (error) throw error;
      return data as SearchResult[];
    },
  });

  function apply(next: TalentSearchCriteria) {
    if ([next.minYears, next.maxYears].some((years) => years != null && (!Number.isFinite(years) || years < 0 || years > 60))
      || (next.minYears != null && next.maxYears != null && next.minYears > next.maxYears)) {
      setValidation('Enter an experience range between 0 and 60 years.');
      return;
    }
    if (!next.terms.length && !next.location.trim() && next.minYears == null && next.maxYears == null && !next.engagement && !next.immediate) {
      setValidation('Enter a role, skills, or a location to search.');
      return;
    }
    setValidation('');
    setCriteria(next);
    setApplied(next);
    setPage(1);
  }

  return (
    <div className="mx-auto max-w-5xl space-y-5">
      <header className="space-y-2">
        <Link to={candidatePath} className="inline-flex items-center gap-2 text-sm font-medium text-[var(--accent)]">
          <ArrowLeft className="h-4 w-4" /> Candidates
        </Link>
        <h1 className="text-3xl font-semibold tracking-tight">Candidate prompt search</h1>
        <p className="text-sm text-[var(--text-secondary)]">
          {workspace === 'vendor' ? 'Search candidates owned by your agency.' : 'Search the candidates you can access in HireNestOS.'}
        </p>
      </header>
      {!canSearch ? <p>Open your own recruiter or vendor workspace to search candidates.</p> : (
        <>
          <form className="space-y-4 rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4 sm:p-5"
            onSubmit={(event) => { event.preventDefault(); apply(parseTalentPrompt(prompt)); }}>
            <Textarea label="Describe the candidate you need" rows={3} maxLength={MAX_TALENT_PROMPT_LENGTH}
              value={prompt} onChange={(event) => { setPrompt(event.target.value); setValidation(''); }}
              placeholder="Include a role, skills, current location, and minimum experience…" />
            <div className="flex flex-wrap items-center gap-3">
              <Button type="submit" loading={Boolean(applied && results.isFetching)} disabled={!prompt.trim()}>
                <Search className="h-4 w-4" /> Search candidates
              </Button>
              <span className="text-xs text-[var(--text-secondary)]">{prompt.length}/{MAX_TALENT_PROMPT_LENGTH}</span>
            </div>
            {!applied && <div className="flex flex-wrap gap-2">
              {examples.map((example) => <Button key={example} size="sm" variant="outline"
                className="!h-auto max-w-full !whitespace-normal text-left" onClick={() => setPrompt(example)}>
                {example}
              </Button>)}
            </div>}
          </form>

          {validation && <p role="alert" className="text-sm text-[var(--status-danger)]">{validation}</p>}

          {criteria && <form className="space-y-3 rounded-xl border border-[var(--border)] p-4"
            onSubmit={(event) => { event.preventDefault(); apply(criteria); }}>
            <h2 className="text-sm font-semibold">Search criteria</h2>
            {criteria.terms.length > 0 && <div className="flex flex-wrap gap-1.5" aria-label="Search terms">
              {criteria.terms.map((term) => <Badge key={term} tone="slate">{talentTermLabel(term)}</Badge>)}
            </div>}
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
              <Input label="Current location" value={criteria.location} maxLength={80}
                onChange={(event) => setCriteria({ ...criteria, location: event.target.value })} />
              <Input label="Minimum years" type="number" min={0} max={60} step="any" value={criteria.minYears ?? ''}
                onChange={(event) => setCriteria({ ...criteria, minYears: event.target.value === '' ? null : event.target.valueAsNumber })} />
              <Input label="Maximum years" type="number" min={0} max={60} step="any" value={criteria.maxYears ?? ''}
                onChange={(event) => setCriteria({ ...criteria, maxYears: event.target.value === '' ? null : event.target.valueAsNumber })} />
              <Select label="Engagement" value={criteria.engagement}
                onChange={(event) => setCriteria({ ...criteria, engagement: event.target.value as TalentSearchCriteria['engagement'] })}
                options={[{ value: '', label: 'Any engagement' }, ...['FTE', 'C2C', 'C2H'].map((value) => ({ value, label: value }))]} />
            </div>
            <div className="flex flex-wrap items-center justify-between gap-3">
              <label className="flex items-center gap-2 text-sm">
                <input type="checkbox" checked={criteria.immediate}
                  onChange={(event) => setCriteria({ ...criteria, immediate: event.target.checked })} />
                Immediate joiners only
              </label>
              <Button type="submit" size="sm" variant="outline" loading={results.isFetching}>Apply criteria</Button>
            </div>
          </form>}

          {applied && <section className="space-y-3" aria-label="Candidate results" aria-busy={results.isFetching}>
            <h2 className="text-lg font-semibold">Candidate results</h2>
            {results.isPending ? <TableSkeleton rows={4} cols={3} /> : results.isError ? (
              <ErrorState message={mapSupabaseError(results.error)} onRetry={() => void results.refetch()} />
            ) : !results.data?.length ? (
              <EmptyState title="No candidates found" description="Try fewer search terms or widen the location and experience criteria." />
            ) : (
              <ul className="divide-y divide-[var(--border)] rounded-xl border border-[var(--border)] bg-[var(--surface)]">
                {results.data.slice(0, pageSize).map((candidate) => <li key={candidate.id} className="space-y-2 p-4">
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div>
                      <Link to={`${candidatePath}/${candidate.id}`} className="inline-flex items-center gap-1.5 font-semibold text-[var(--accent)]">
                        {candidate.full_name} <ArrowUpRight className="h-3.5 w-3.5" />
                      </Link>
                      {candidate.current_title && <p className="text-sm">{candidate.current_title}</p>}
                    </div>
                    {candidate.matched_terms.length > 0 && <Badge tone="info">{candidate.matched_terms.length} matched terms</Badge>}
                  </div>
                  <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm text-[var(--text-secondary)]">
                    {candidate.location && <span className="inline-flex items-center gap-1"><MapPin className="h-3.5 w-3.5" />{candidate.location}</span>}
                    {candidate.total_experience_years != null && <span>{candidate.total_experience_years} years</span>}
                    {candidate.employment_type && <span>{candidate.employment_type}</span>}
                    {candidate.notice_period === 'immediate' && <span>Immediate joiner</span>}
                  </div>
                  {candidate.matched_terms.length > 0 && <p className="text-sm">
                    <span className="font-medium">Found in profile</span> · {candidate.matched_terms.map(talentTermLabel).join(', ')}
                  </p>}
                </li>)}
              </ul>
            )}
            {(page > 1 || (results.data?.length ?? 0) > pageSize) && <div className="flex justify-end gap-2">
              <Button size="sm" variant="outline" disabled={page === 1 || results.isFetching} onClick={() => setPage(page - 1)}>Previous</Button>
              <Button size="sm" variant="outline" disabled={(results.data?.length ?? 0) <= pageSize || results.isFetching} onClick={() => setPage(page + 1)}>Next</Button>
            </div>}
          </section>}
        </>
      )}
    </div>
  );
}
