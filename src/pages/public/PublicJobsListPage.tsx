import React from 'react';
import { RequirementRibbon } from '../../components/domain/RequirementRibbon';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { Briefcase, Building2, Clock3, MapPin, Search, Wallet } from 'lucide-react';
import { listPublicJobs, type PublicJobSummary } from '../../api/publicJobs';
import { PublicNav, PUBLIC_FONT } from './PublicNav';

const EMPLOYMENT_LABEL: Record<string, string> = {
  full_time: 'Full-time',
  contract: 'Contract',
  contract_to_hire: 'Contract to hire',
  part_time: 'Part-time',
};

const WORK_MODE_LABEL: Record<string, string> = {
  onsite: 'On-site',
  hybrid: 'Hybrid',
  remote: 'Remote',
};

type EmploymentFilter = 'all' | 'full_time' | 'contract' | 'contract_to_hire';

const FILTER_OPTIONS: { value: EmploymentFilter; label: string }[] = [
  { value: 'all', label: 'All jobs' },
  { value: 'full_time', label: 'Full-time' },
  { value: 'contract', label: 'Contract' },
  { value: 'contract_to_hire', label: 'Contract to hire' },
];

function formatExperience(min: number | null, max: number | null): string {
  if (min == null && max == null) return 'Any experience';
  if (min != null && max != null) return `${min}–${max} years`;
  if (min != null) return `${min}+ years`;
  return `Up to ${max} years`;
}

function formatPostedDate(iso: string): string {
  const date = new Date(iso);
  return Number.isNaN(date.getTime())
    ? iso
    : date.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
}

export const PublicJobsListPage: React.FC = () => {
  const [query, setQuery] = React.useState('');
  const [typeFilter, setTypeFilter] = React.useState<EmploymentFilter>('all');

  const { data: jobs = [], isLoading, isError, refetch } = useQuery({
    queryKey: ['public_jobs_list'],
    queryFn: () => listPublicJobs(100, 0),
  });

  const filtered = React.useMemo(() => {
    let result = jobs;
    if (typeFilter !== 'all') result = result.filter((job) => job.employment_type === typeFilter);
    const term = query.trim().toLowerCase();
    if (term) {
      result = result.filter((job) =>
        [job.title, job.location, job.client_org_name].some((value) => value?.toLowerCase().includes(term))
      );
    }
    return result;
  }, [jobs, query, typeFilter]);

  return (
    <div className="min-h-screen bg-[#F5F7FA] text-[#15263D]" style={{ fontFamily: PUBLIC_FONT }}>
      <PublicNav />

      <main className="mx-auto max-w-6xl px-5 pb-16 pt-10 sm:px-8 sm:pt-14">
        <section className="mb-2 grid overflow-hidden rounded-xl border border-[#294563] bg-gradient-to-br from-[#10243B] via-[#142D49] to-[#1A3656] px-5 py-7 text-white shadow-[0_12px_30px_rgba(15,35,60,0.12)] sm:px-8 sm:py-9 lg:grid-cols-[minmax(0,1fr)_auto] lg:items-end lg:gap-12 lg:px-10 lg:py-11">
          <div>
            <div className="mb-4 inline-flex items-center gap-2 text-[13px] font-medium text-slate-300">
              <span className="h-2 w-2 rounded-full bg-emerald-600" aria-hidden="true" />
              {jobs.length} open {jobs.length === 1 ? 'role' : 'roles'}
            </div>
            <h1 className="max-w-3xl text-[clamp(2.125rem,6vw,3rem)] font-semibold leading-[1.08] tracking-[-0.045em] text-white lg:text-[48px]">
              Find work that fits.
            </h1>
            <p className="mt-4 max-w-2xl text-[15px] leading-7 text-slate-300 sm:text-[16px]">
              Explore current opportunities across the HireNest network and see the details before you apply.
            </p>
          </div>
          <div className="hidden border-l border-white/20 pl-7 lg:block">
            <p className="text-[12px] font-medium text-slate-300">A clearer way to move forward</p>
            <p className="mt-1 max-w-xs text-[14px] font-semibold text-white">Roles, requirements and next steps in one place.</p>
          </div>
        </section>

        <section aria-label="Search and filter jobs" className="py-6 sm:py-7">
          <label htmlFor="job-search" className="mb-2 block text-[13px] font-semibold text-[#253B56]">
            Search opportunities
          </label>
          <div className="flex h-12 max-w-2xl items-center gap-3 rounded-lg border border-slate-300 bg-white px-4 transition focus-within:border-blue-700 focus-within:ring-2 focus-within:ring-blue-100">
            <Search className="h-[18px] w-[18px] shrink-0 text-slate-500" aria-hidden="true" />
            <input
              id="job-search"
              type="search"
              placeholder="Job title, location or company"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              className="h-full min-w-0 flex-1 bg-transparent text-[14px] text-slate-900 outline-none placeholder:text-slate-400"
            />
          </div>
          <div className="mt-4 flex flex-wrap gap-2" role="group" aria-label="Filter by job type">
            {FILTER_OPTIONS.map((option) => {
              const active = typeFilter === option.value;
              const count = option.value === 'all'
                ? jobs.length
                : jobs.filter((job) => job.employment_type === option.value).length;
              return (
                <button
                  key={option.value}
                  type="button"
                  aria-pressed={active}
                  onClick={() => setTypeFilter(option.value)}
                  className={`inline-flex min-h-10 items-center gap-2 rounded-md border px-3.5 text-[13px] font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700 ${
                    active
                      ? 'border-[#1D4ED8] bg-[#1D4ED8] text-white'
                      : 'border-slate-300 bg-white text-slate-700 hover:border-slate-400 hover:bg-slate-50'
                  }`}
                >
                  {option.label}
                  <span className={active ? 'text-blue-100' : 'text-slate-500'}>{count}</span>
                </button>
              );
            })}
          </div>
        </section>

        <section aria-label="Open jobs">
          <div className="mb-3 flex items-end justify-between gap-4 border-b border-slate-200 pb-3">
            <div>
              <h2 className="text-[18px] font-semibold tracking-[-0.02em] text-[#192F4B]">Open roles</h2>
              <p className="mt-1 text-[13px] text-slate-600">
                {isLoading ? 'Loading opportunities…' : `${filtered.length} ${filtered.length === 1 ? 'role' : 'roles'} matching your search`}
              </p>
            </div>
            {!isLoading && <span className="text-[12px] text-slate-500">Updated as new roles open</span>}
          </div>

          {isLoading ? (
            <div className="divide-y divide-slate-200 rounded-lg border border-slate-200 bg-white" aria-label="Loading jobs">
              {[0, 1, 2].map((item) => <div key={item} className="h-32 animate-pulse bg-slate-100/80" />)}
            </div>
          ) : isError ? (
            <div className="rounded-lg border border-rose-200 bg-white p-6" role="alert">
              <p className="font-semibold text-slate-900">Jobs could not be loaded.</p>
              <p className="mt-1 text-[13px] text-slate-600">Check your connection, then try again.</p>
              <button type="button" onClick={() => void refetch()} className="mt-4 min-h-10 rounded-md bg-[#1D4ED8] px-4 text-[13px] font-semibold text-white hover:bg-blue-800 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700">Try again</button>
            </div>
          ) : filtered.length === 0 ? (
            <div className="rounded-lg border border-slate-200 bg-white px-6 py-14 text-center">
              <h3 className="text-[17px] font-semibold text-[#192F4B]">No roles match those filters</h3>
              <p className="mt-2 text-[14px] text-slate-600">Try another title, location or job type.</p>
              <button type="button" onClick={() => { setQuery(''); setTypeFilter('all'); }} className="mt-4 min-h-10 rounded-md border border-slate-300 px-4 text-[13px] font-semibold text-slate-700 hover:bg-slate-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700">Clear filters</button>
            </div>
          ) : (
            <div className="divide-y divide-slate-200 overflow-hidden rounded-lg border border-slate-200 bg-white">
              {filtered.map((job) => <JobRow key={job.id} job={job} />)}
            </div>
          )}
        </section>

        <div className="mt-5 border-l-[3px] border-[#2C5E9E] bg-[#EAF0F7] px-4 py-3 text-[13px] leading-6 text-slate-700 sm:px-5">
          Contract roles are intended for eligible vendor bench profiles. Full-time roles may accept direct candidate applications.
        </div>
      </main>
    </div>
  );
};

const EMPLOYMENT_TONE: Record<string, string> = {
  contract: 'border-amber-300 bg-amber-50 text-amber-900',
  contract_to_hire: 'border-teal-300 bg-teal-50 text-teal-900',
  full_time: 'border-emerald-300 bg-emerald-50 text-emerald-900',
  part_time: 'border-slate-300 bg-slate-100 text-slate-700',
};

const JobRow: React.FC<{ job: PublicJobSummary }> = ({ job }) => {
  const employmentType = job.employment_type || 'full_time';
  const company = job.client_org_name || 'HireNest partner';
  const initial = company.trim().charAt(0).toUpperCase();
  const postedDate = new Date(job.posted_at);

  return (
    <Link
      to={`/jobs/${encodeURIComponent(job.slug)}`}
      className="group grid gap-4 px-4 py-5 transition-colors hover:bg-[#F8FAFD] focus-visible:relative focus-visible:z-10 focus-visible:outline-2 focus-visible:outline-inset focus-visible:outline-blue-700 md:grid-cols-[auto_minmax(0,1fr)_auto] md:items-center md:gap-5 md:px-6 md:py-6"
    >
      <div className="flex h-12 w-12 items-center justify-center rounded-lg border border-slate-200 bg-[#EDF2F8] text-[17px] font-semibold text-[#284B73]" aria-hidden="true">
        {initial}
      </div>
      <div className="min-w-0">
        <div className="mb-1.5"><RequirementRibbon requirement={{ title: job.title, currency: job.currency }} /></div>
        <h3 className="truncate text-[17px] font-semibold tracking-[-0.02em] text-[#172D49] group-hover:text-[#1D4ED8] sm:text-[18px]">
          {job.title}
        </h3>
        <p className="mt-1 flex items-center gap-1.5 text-[13px] text-slate-600">
          <Building2 className="h-3.5 w-3.5 shrink-0 text-slate-500" aria-hidden="true" />
          <span className="truncate">{company}</span>
        </p>
        <div className="mt-3 flex flex-wrap gap-x-4 gap-y-2 text-[12px] text-slate-600 sm:text-[13px]">
          {job.location && <span className="inline-flex items-center gap-1.5"><MapPin className="h-3.5 w-3.5 text-slate-500" aria-hidden="true" />{job.location}{job.work_mode ? ` · ${WORK_MODE_LABEL[job.work_mode]}` : ''}</span>}
          <span className="inline-flex items-center gap-1.5"><Clock3 className="h-3.5 w-3.5 text-slate-500" aria-hidden="true" />{formatExperience(job.min_experience, job.max_experience)}</span>
          <span className="inline-flex items-center gap-1.5"><Briefcase className="h-3.5 w-3.5 text-slate-500" aria-hidden="true" />{EMPLOYMENT_LABEL[employmentType] || 'Full-time'}</span>
          {job.budget_label && (
            <span className="inline-flex items-center gap-1.5">
              <Wallet className="h-3.5 w-3.5 text-slate-500" aria-hidden="true" />
              Budget {job.budget_label}
            </span>
          )}
        </div>
      </div>
      <div className="flex items-center justify-between gap-4 border-t border-slate-100 pt-3 md:flex-col md:items-end md:border-0 md:pt-0">
        <span className={`inline-flex min-h-7 items-center rounded-md border px-2.5 text-[11px] font-semibold ${EMPLOYMENT_TONE[employmentType] || EMPLOYMENT_TONE.full_time}`}>
          {EMPLOYMENT_LABEL[employmentType] || 'Full-time'}
        </span>
        <span className="text-[12px] text-slate-500">
          {Number.isNaN(postedDate.getTime()) ? 'Open role' : `Posted ${postedDate.toLocaleDateString(undefined, { day: 'numeric', month: 'short' })}`}
        </span>
      </div>
    </Link>
  );
};

export default PublicJobsListPage;
