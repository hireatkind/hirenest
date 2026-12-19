import { OnboardingFields } from '../../components/domain/OnboardingFields';
import { SubmissionInformationFields } from '../../components/domain/SubmissionInformationFields';
import { fetchMyCandidateProfile } from '../../api/candidates';
import type { SubmissionInformation } from '../../types/db';
import { isApplicationTimeout, publicApplicationReturnPath } from '../../lib/publicApplication';
import { cleanOnboarding, emptyOnboarding, validateOnboarding } from '../../lib/onboarding';
import React, { useEffect, useMemo, useState } from 'react';
import { RequirementRibbon } from '../../components/domain/RequirementRibbon';
import { useParams, useNavigate, useLocation, Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import {
  Briefcase,
  Building2,
  Calendar,
  CheckCircle2,
  Clock,
  Wallet,
  MapPin,
  Share2,
  MessageCircle,
  Users,
} from 'lucide-react';
import { fetchPublicJob } from '../../api/publicJobs';
import { useAuth } from '../../auth/AuthProvider';
import { applyToRequirementRpc } from '../../api/submissions';
import { supabase } from '../../lib/supabase';
import { parseJobDescription } from '../../lib/jobDescription';
import { mapSupabaseError } from '../../lib/errors';
import { formatSlaHours } from '../../lib/format';
import { parseRequirementMeta } from '../../lib/enterpriseLifecycle';
import { Button, Dialog, Input } from '../../components/ui/kit';
import { PublicNav, PUBLIC_FONT } from './PublicNav';

const EMPLOYMENT_LABEL: Record<string, string> = {
  full_time: 'Full-time',
  contract: 'Contract',
  contract_to_hire: 'Contract to Hire',
  part_time: 'Part-time',
};

const WORK_MODE_LABEL: Record<string, string> = {
  onsite: 'On-site',
  hybrid: 'Hybrid',
  remote: 'Remote',
};

function formatExperience(min: number | null, max: number | null): string {
  if (min == null && max == null) return 'Any';
  if (min != null && max != null) return `${min}–${max} yrs`;
  if (min != null) return `${min}+ yrs`;
  return `Up to ${max} yrs`;
}

function formatPostedDate(iso: string): string {
  try {
    return new Date(iso).toLocaleDateString(undefined, {
      day: 'numeric',
      month: 'short',
      year: 'numeric',
    });
  } catch {
    return iso;
  }
}

export const PublicJobPage: React.FC = () => {
  const { slug } = useParams<{ slug: string }>();
  const navigate = useNavigate();
  const location = useLocation();
  const { session, profile, refreshProfile, loading: authLoading } = useAuth();
  const [applyOpen, setApplyOpen] = useState(false);

  // Route state may carry job data from the short-link resolver (bypasses RLS)
  const routeJobData = (location.state as { jobData?: Record<string, unknown> } | null)?.jobData;

  const {
    data: fetchedJob,
    isLoading,
    isError,
  } = useQuery({
    queryKey: ['public_job', slug],
    queryFn: () => fetchPublicJob(slug!),
    enabled: Boolean(slug),
    retry: 1,
  });

  // Use fetched job, or fall back to route state from short-link resolver
  const job = fetchedJob || (routeJobData ? {
    id: String(routeJobData.id || ''),
    slug: String(routeJobData.slug || routeJobData.id || ''),
    title: String(routeJobData.title || ''),
    description: String(routeJobData.description || ''),
    skills: Array.isArray(routeJobData.skills) ? routeJobData.skills as string[] : [],
    min_experience: typeof routeJobData.min_experience === 'number' ? routeJobData.min_experience : null,
    max_experience: typeof routeJobData.max_experience === 'number' ? routeJobData.max_experience : null,
    location: typeof routeJobData.location === 'string' ? routeJobData.location : null,
    work_mode: (routeJobData.work_mode as 'onsite' | 'hybrid' | 'remote') || null,
    employment_type: (routeJobData.employment_type as 'full_time' | 'contract' | 'contract_to_hire' | 'part_time') || null,
    openings: typeof routeJobData.openings === 'number' ? routeJobData.openings : 1,
    currency: String(routeJobData.currency || 'INR'),
    budget_label: undefined,
    submission_sla_hours: typeof routeJobData.submission_sla_hours === 'number' ? routeJobData.submission_sla_hours : null,
    client_org_name: null,
    status: typeof routeJobData.status === 'string' ? routeJobData.status : undefined,
    posted_at: String(routeJobData.created_at || new Date().toISOString()),
  } : null);

  useEffect(() => {
    if (!job) return;
    document.title = `${job.title} - ${job.client_org_name || 'HireNest'}`;
    const metaDescription = document.querySelector('meta[name="description"]');
    const desc = (job.description || '').slice(0, 160);
    if (metaDescription) metaDescription.setAttribute('content', desc);
  }, [job]);

  // If the visitor arrives with ?apply=1 (e.g. after an external auth
  // redirect), re-open the apply modal automatically.
  useEffect(() => {
    if (!job || authLoading) return;
    const params = new URLSearchParams(window.location.search);
    if (params.get('apply') === '1' && !(job.status && job.status !== 'open')) setApplyOpen(true);
  }, [job, authLoading]);

  const handleShare = async () => {
    const url = window.location.href;
    if (navigator.share) {
      try {
        await navigator.share({ title: job?.title, text: job?.title, url });
        return;
      } catch {
        /* cancelled */
      }
    }
    try {
      await navigator.clipboard.writeText(url);
    } catch {
      /* ignore */
    }
  };

  const whatsAppHref = useMemo(() => {
    if (!job) return '#';
    const locality = parseRequirementMeta(job.currency).localCandidatesOnly
      ? `\nOnly candidates currently based in ${job.location || 'the job location'} should apply.` : '';
    const text = `${job.title} at ${job.client_org_name || 'HireNest'}${locality}\n${window.location.href}`;
    return `https://wa.me/?text=${encodeURIComponent(text)}`;
  }, [job]);

  const isClosedJob = Boolean(job?.status && job.status !== 'open');

  if (isLoading && !job) {
    return (
      <div
        className="min-h-screen flex items-center justify-center"
        style={{ background: 'var(--app-bg)', color: 'var(--text-secondary)' }}
      >
        <div className="animate-pulse text-sm">Loading job…</div>
      </div>
    );
  }

  if ((isError && !job) || !job) {
    return (
      <div
        className="min-h-screen flex items-center justify-center p-6"
        style={{ background: 'var(--app-bg)', color: 'var(--text-primary)' }}
      >
        <div className="max-w-md text-center space-y-3">
          <h1 className="text-xl font-semibold">We couldn&apos;t find this role</h1>
          <p
            className="text-sm"
            style={{ color: 'var(--text-secondary)' }}
          >
            The link may be incomplete. Browse the roles we&apos;re hiring for right now.
          </p>
          <Link
            to="/jobs"
            className="inline-block mt-2 mr-4 text-sm font-medium underline"
            style={{ color: 'var(--accent)' }}
          >
            View open roles
          </Link>
          <Link
            to="/"
            className="inline-block mt-2 text-sm underline"
            style={{ color: 'var(--accent)' }}
          >
            Return to HireNest
          </Link>
        </div>
      </div>
    );
  }

  const empLabel = EMPLOYMENT_LABEL[job.employment_type || ''] || 'Full-time';
  const overview = [
    { icon: <MapPin className="h-4 w-4" />, label: 'Location', value: job.location || 'Not specified' },
    { icon: <Building2 className="h-4 w-4" />, label: 'Work mode', value: job.work_mode ? WORK_MODE_LABEL[job.work_mode] : 'Not specified' },
    { icon: <Clock className="h-4 w-4" />, label: 'Experience', value: formatExperience(job.min_experience, job.max_experience) },
    { icon: <Briefcase className="h-4 w-4" />, label: 'Employment', value: empLabel },
    ...(job.budget_label
      ? [{ icon: <Wallet className="h-4 w-4" />, label: 'Budget', value: job.budget_label }]
      : []),
    { icon: <Users className="h-4 w-4" />, label: 'Openings', value: `${job.openings}` },
    { icon: <Calendar className="h-4 w-4" />, label: 'Posted', value: formatPostedDate(job.posted_at) },
    ...(job.submission_sla_hours
      ? [{ icon: <Clock className="h-4 w-4" />, label: 'Application window', value: formatSlaHours(job.submission_sla_hours) }]
      : []),
  ];

  return (
    <div className="min-h-screen bg-[#0B1422] text-slate-100" style={{ fontFamily: PUBLIC_FONT }}>
      <PublicNav tone="dark" />
      <main className="mx-auto w-full max-w-6xl px-4 pb-16 pt-4 sm:px-6 sm:pt-6 lg:px-8">
        <header className="rounded-xl border border-[#294563] bg-gradient-to-br from-[#10243B] via-[#142D49] to-[#1A3656] px-5 py-6 shadow-[0_12px_30px_rgba(0,0,0,0.18)] sm:px-8 sm:py-9 lg:px-10 lg:py-10">
          <Link to="/jobs" className="inline-flex min-h-10 max-w-full items-center text-[13px] font-semibold text-blue-200 transition-colors hover:text-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-300">
            <span aria-hidden="true" className="mr-2 text-lg">←</span> All open roles
          </Link>
          <div className="mt-5 grid min-w-0 gap-6 lg:grid-cols-[minmax(0,1fr)_auto] lg:items-end lg:gap-8">
            <div className="min-w-0">
              <div className="mb-2"><RequirementRibbon requirement={job} /></div>
              <div className="mb-3 flex flex-wrap items-center gap-x-3 gap-y-1 text-[13px]">
                <span className={`inline-flex items-center gap-2 font-semibold ${isClosedJob ? 'text-slate-300' : 'text-emerald-300'}`}>
                  <span className={`h-2 w-2 rounded-full ${isClosedJob ? 'bg-slate-400' : 'bg-emerald-600'}`} aria-hidden="true" />
                  {isClosedJob ? 'Applications closed' : 'Applications open'}
                </span>
                {job.client_org_name && <span className="break-words text-slate-300">{job.client_org_name}</span>}
              </div>
              <h1 className="max-w-4xl break-words [overflow-wrap:anywhere] text-[clamp(2rem,5vw,3.25rem)] font-semibold leading-[1.08] tracking-[-0.045em] text-white">{job.title}</h1>
              <div className="mt-5 flex max-w-full flex-wrap gap-x-5 gap-y-3 text-[13px] text-slate-200 sm:text-[14px]">
                {job.location && <span className="inline-flex min-w-0 max-w-full items-start gap-2 break-words [overflow-wrap:anywhere]"><MapPin className="mt-0.5 h-4 w-4 shrink-0 text-slate-300" aria-hidden="true" />{job.location}{job.work_mode ? ` · ${WORK_MODE_LABEL[job.work_mode]}` : ''}</span>}
                <span className="inline-flex items-center gap-2"><Clock className="h-4 w-4 shrink-0 text-slate-300" aria-hidden="true" />{formatExperience(job.min_experience, job.max_experience)}</span>
                <span className="inline-flex items-center gap-2"><Briefcase className="h-4 w-4 shrink-0 text-slate-300" aria-hidden="true" />{empLabel}</span>
                <span className="inline-flex items-center gap-2"><Users className="h-4 w-4 shrink-0 text-slate-300" aria-hidden="true" />{job.openings} {job.openings === 1 ? 'opening' : 'openings'}</span>
              </div>
              {parseRequirementMeta(job.currency).localCandidatesOnly && (
                <p className="mt-4 text-[14px] font-semibold text-amber-100">
                  Only candidates currently based in {job.location || 'the job location'} should apply.
                </p>
              )}
            </div>
            <div className="flex w-full flex-wrap items-center gap-2 sm:w-auto lg:justify-end">
              <button type="button" onClick={handleShare} aria-label="Share this job" className="inline-flex min-h-11 flex-1 items-center justify-center gap-2 rounded-md border border-slate-500 bg-[#0D1B2C]/60 px-4 text-[13px] font-semibold text-white transition-colors hover:bg-white/10 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-300 sm:flex-none">
                <Share2 className="h-4 w-4" aria-hidden="true" /> Share
              </button>
              <a href={whatsAppHref} target="_blank" rel="noopener noreferrer" className="inline-flex min-h-11 flex-1 items-center justify-center gap-2 rounded-md border border-slate-500 bg-[#0D1B2C]/60 px-4 text-[13px] font-semibold text-white transition-colors hover:bg-white/10 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-300 sm:flex-none">
                <MessageCircle className="h-4 w-4" aria-hidden="true" /> WhatsApp
              </a>
            </div>
          </div>
        </header>

        <div className="grid min-w-0 grid-cols-1 gap-7 py-7 sm:gap-8 sm:py-9 lg:grid-cols-[minmax(0,1fr)_320px] lg:gap-12">
        <div className="min-w-0 space-y-9">
          {isClosedJob && (
            <div className="border-l-[3px] border-amber-400 bg-amber-400/10 px-4 py-3.5" role="status">
              <p className="text-[14px] font-semibold text-amber-100">This position is no longer accepting applications.</p>
              <Link to="/jobs" className="mt-1 inline-block text-[13px] font-semibold text-blue-200 underline underline-offset-2">
                View roles we&apos;re hiring for now
              </Link>
            </div>
          )}

          <section className="min-w-0 space-y-4">
            <h2 className="text-[21px] font-semibold tracking-[-0.025em] text-white">About the role</h2>
          {(() => {
            const parsed = parseJobDescription(job.description);
            return (
              <>
                {parsed.body && (
                  <div className="max-w-[74ch] break-words text-[14px] leading-6 text-slate-300 sm:text-[15px] sm:leading-7">
                    <p className="whitespace-pre-wrap">
                      {parsed.body.split(/(https?:\/\/[^\s]+)/g).map((part, i) =>
                        /^https?:\/\//.test(part) ? (
                          <a
                            key={i}
                            href={part}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="break-all font-medium text-blue-300 underline underline-offset-2"
                          >
                            {part}
                          </a>
                        ) : (
                          part
                        ),
                      )}
                    </p>
                  </div>
                )}
                {parsed.docId && (
                  <div className="overflow-hidden rounded-lg border border-slate-700 bg-[#111E2E]">
                    <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-700 px-4 py-3">
                      <span className="text-[13px] font-semibold text-slate-100">Job description</span>
                      <a href={parsed.docUrl || '#'} target="_blank" rel="noopener noreferrer" className="text-[13px] font-semibold text-blue-300 underline underline-offset-2">Open document ↗</a>
                    </div>
                    <iframe
                      src={`https://docs.google.com/document/d/${parsed.docId}/preview`}
                      className="h-[520px] w-full border-0 sm:h-[680px]"
                      title="Job description"
                    />
                  </div>
                )}
                {parsed.notes && (
                  <div className="max-w-[74ch] border-t border-slate-700 pt-5">
                    <h3 className="text-[16px] font-semibold text-white">Additional information</h3>
                    <p className="mt-2 whitespace-pre-wrap text-[14px] leading-7 text-slate-300">{parsed.notes}</p>
                  </div>
                )}
                {!parsed.body && !parsed.docId && !parsed.notes && (
                  <div className="border-y border-slate-700 py-5">
                    <p className="text-[14px] leading-6 text-slate-300">
                      Details for this role are available on request.
                    </p>
                  </div>
                )}
              </>
            );
          })()}
          </section>

          {job.skills.length > 0 && (
            <section className="space-y-4 border-t border-slate-700 pt-7">
              <h2 className="text-[21px] font-semibold tracking-[-0.025em] text-white">Skills for this role</h2>
              <div className="flex flex-wrap gap-2">
                {job.skills.map((s) => (
                  <span key={s} className="inline-flex min-h-9 max-w-full items-center rounded-md border border-slate-600 bg-[#111E2E] px-3 text-[13px] font-medium text-slate-200">
                    {s}
                  </span>
                ))}
              </div>
            </section>
          )}
        </div>

        <aside className="space-y-5 lg:sticky lg:top-20 lg:self-start">
          <section className="overflow-hidden rounded-lg border border-slate-700 bg-[#111E2E]">
            <div className="border-b border-slate-700 px-5 py-4">
              <h2 className="text-[16px] font-semibold tracking-[-0.02em] text-white">Role details</h2>
              <p className="mt-1 text-[12px] text-slate-400">Key information at a glance</p>
            </div>
            <dl className="divide-y divide-slate-700 px-5">
              {overview.map((o) => (
                <div key={o.label} className="flex items-start justify-between gap-3 py-3">
                  <dt className="flex items-center gap-2 text-[12px] font-medium text-slate-400">
                    <span className="text-slate-400" aria-hidden="true">{o.icon}</span>
                    {o.label}
                  </dt>
                  <dd className="max-w-[58%] break-words text-right text-[13px] font-semibold text-slate-100">{o.value}</dd>
                </div>
              ))}
            </dl>
          </section>

          <section className="rounded-lg border border-[#294563] bg-[#142D49] p-5">
            <h2 className="text-[16px] font-semibold text-white">Ready to apply?</h2>
            <p className="mt-1.5 text-[13px] leading-5 text-slate-300">
              {session ? 'Your application will use your HireNest candidate profile.' : 'Sign in or create a candidate profile to apply.'}
            </p>
            <button
              type="button"
              disabled={isClosedJob}
              onClick={() => setApplyOpen(true)}
              className="mt-4 inline-flex min-h-11 w-full items-center justify-center rounded-md bg-[#1D4ED8] px-4 text-[14px] font-semibold text-white transition-colors hover:bg-blue-800 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-800 disabled:cursor-not-allowed disabled:bg-slate-400"
            >
              {isClosedJob ? 'Applications closed' : 'Apply for this role'}
            </button>
            <div className="mt-3 flex gap-2 border-t border-[#C9D7E8] pt-3">
              <button type="button" onClick={handleShare} className="min-h-10 flex-1 rounded-md border border-slate-500 bg-[#0D1B2C]/60 px-3 text-[12px] font-semibold text-white hover:bg-white/10 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-300">Share role</button>
              <a href={whatsAppHref} target="_blank" rel="noopener noreferrer" className="inline-flex min-h-10 flex-1 items-center justify-center rounded-md border border-slate-500 bg-[#0D1B2C]/60 px-3 text-[12px] font-semibold text-white hover:bg-white/10 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-300">WhatsApp</a>
            </div>
          </section>
        </aside>
        </div>
      </main>

      <ApplyModal
        open={applyOpen}
        onClose={() => setApplyOpen(false)}
        job={job}
        session={session}
        profile={profile}
        refreshProfile={refreshProfile}
        onApplied={() => {
          setApplyOpen(false);
          navigate('/candidate/applications?applied=1');
        }}
      />
    </div>
  );
};

// ---------------------------------------------------------------------
// Apply modal: lets an unauthenticated visitor sign in or create a
// candidate account inline, then confirms the details for this job —
// no full-page navigation. Reuses the same supabase.auth + RPC calls as
// the dedicated sign-in/sign-up pages, so no parallel auth path exists.
// ---------------------------------------------------------------------

type ApplyStep = 'role_select' | 'choice' | 'signin' | 'signup' | 'details' | 'confirm_email' | 'done' | 'wrong_role';
type ApplyRole = 'candidate' | 'vendor' | 'freelancer';

const ApplyModal: React.FC<{
  open: boolean;
  onClose: () => void;
  job: { id: string; title: string; currency: string; location: string | null } | undefined;
  session: unknown;
  profile: { id: string; role?: string } | null;
  refreshProfile: () => Promise<void>;
  onApplied: () => void;
}> = ({ open, onClose, job, session, profile, refreshProfile, onApplied }) => {
  const [step, setStep] = useState<ApplyStep>('role_select');
  const [selectedRole, setSelectedRole] = useState<ApplyRole>('candidate');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [fullName, setFullName] = useState('');
  const [onboarding,setOnboarding]=useState({...emptyOnboarding});
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [applying, setApplying] = useState(false);
  const [alreadySubmitted, setAlreadySubmitted] = useState(false);
  const [candidateProfileId, setCandidateProfileId] = useState<string>();
  const { data: candidate, isLoading: loadingCandidate } = useQuery({
    queryKey: ['my_candidate_profile', candidateProfileId],
    queryFn: () => fetchMyCandidateProfile(candidateProfileId!),
    enabled: open && step === 'details' && Boolean(candidateProfileId),
  });

  // Reset to the right starting step whenever the modal opens.
  useEffect(() => {
    if (!open) return;
    setError(null);
    setLoading(false);
    setCandidateProfileId(profile?.id);
    if (session && profile?.role === 'candidate') {
      setStep('details');
    } else if (session && profile?.role && profile.role !== 'candidate') {
      setStep('wrong_role');
    } else {
      setStep('role_select');
    }
  }, [open]);

  const submitApplication = async (information: SubmissionInformation) => {
    if (!job || applying) return;
    setApplying(true);
    setError(null);
    try {
      const result = await applyToRequirementRpc(job.id, information);
      if (result?.status !== 'created' && result?.status !== 'duplicate') {
        throw new Error('Could not confirm the application. Please try again.');
      }
      setAlreadySubmitted(result.status === 'duplicate');
      setStep('done');
    } catch (e) {
      setError(isApplicationTimeout(e)
        ? 'The application took too long to confirm. Try again to check whether it was received.'
        : mapSupabaseError(e));
    } finally {
      setApplying(false);
    }
  };

  const handleSignIn = async () => {
    setLoading(true);
    setError(null);
    try {
      const { data, error: signInErr } = await supabase.auth.signInWithPassword({
        email: email.trim(),
        password,
      });
      if (signInErr) throw signInErr;
      setCandidateProfileId(data.user.id);
      setStep('details');
      void refreshProfile();
    } catch (e) {
      setError(isApplicationTimeout(e) ? 'Sign-in timed out. Please try again.' : mapSupabaseError(e));
    } finally {
      setLoading(false);
    }
  };

  const handleSignUp = async () => {
    setLoading(true);
    setError(null);
    try {
      validateOnboarding(onboarding,'candidate');
      const cleanEmail = email.trim();
      const { data, error: signUpErr } = await supabase.auth.signUp({
        email: cleanEmail,
        password,
        options: {
          emailRedirectTo: `${window.location.origin}/email-confirmed?${new URLSearchParams({
            returnTo: publicApplicationReturnPath(window.location.pathname) || '',
          })}`,
          data: {
            full_name: fullName.trim(),
            signup_intent: 'candidate',
            onboarding_version: '1',
            onboarding: cleanOnboarding(onboarding,'candidate'),
          },
        },
      });

      let candidateId = data.user?.id;
      if (
        signUpErr?.message?.toLowerCase().includes('already registered') ||
        (data?.user && Array.isArray(data.user.identities) && data.user.identities.length === 0)
      ) {
        const { data: signIn, error: signInErr } = await supabase.auth.signInWithPassword({
          email: cleanEmail,
          password,
        });
        if (signInErr) {
          throw new Error(
            'An account with this email already exists. Try signing in instead.'
          );
        }
        candidateId = signIn.user.id;
      } else if (signUpErr) {
        throw signUpErr;
      } else if (!data.session) {
        setStep('confirm_email');
        return;
      }

      setCandidateProfileId(candidateId);
      setStep('details');
      void refreshProfile();
    } catch (e) {
      setError(isApplicationTimeout(e)
        ? 'Account setup took too long to confirm. Check your email first. If you already have an account, sign in to finish applying.'
        : mapSupabaseError(e));
    } finally {
      setLoading(false);
    }
  };

  const title =
    step === 'done'
      ? alreadySubmitted ? 'Application already received' : 'Application submitted'
      : step === 'confirm_email' ? 'Confirm your email'
      : step === 'wrong_role'
        ? 'Candidate account required'
        : step === 'role_select'
            ? 'How would you like to proceed?'
            : `Apply${job ? ` for ${job.title}` : ''}`;

  return (
    <Dialog open={open} onClose={onClose} title={title} maxWidth="max-w-[420px]">
      {job && parseRequirementMeta(job.currency).localCandidatesOnly && ['role_select', 'choice', 'signin', 'signup', 'details'].includes(step) && (
        <p className="mb-3 rounded-md bg-[var(--status-warning-bg)] p-3 text-sm text-[var(--status-warning)]">
          Only candidates currently based in {job.location || 'the job location'} should apply.
        </p>
      )}
      {step === 'details' && job && (
        <div className="space-y-3 py-3">
          {loadingCandidate ? <p role="status" className="text-sm">Loading your profile…</p> : (
            <>
              <SubmissionInformationFields key={job.id} id="public-job-application" candidate={candidate}
                requirementLocation={job.location} disabled={applying} onSubmit={submitApplication} />
              {error && <p role="alert" className="text-sm text-[var(--status-danger)]">{error}</p>}
              <Button type="submit" form="public-job-application" className="w-full" loading={applying}>
                Confirm application
              </Button>
            </>
          )}
        </div>
      )}

      {step === 'confirm_email' && (
        <div className="space-y-3 py-3">
          <p className="text-sm text-[var(--text-secondary)]">
            Open the confirmation link in your email to return to this job and finish applying.
          </p>
          <Button type="button" variant="outline" className="w-full" onClick={() => setStep('signin')}>
            Sign in after confirming
          </Button>
        </div>
      )}

      {step === 'done' && (
        <div className="text-center py-4 space-y-3">
          <CheckCircle2 className="w-10 h-10 mx-auto" style={{ color: 'var(--status-success, #16A34A)' }} />
          <p className="text-sm" style={{ color: 'var(--text-secondary)' }}>
            Your application has been submitted. You can track its status from your dashboard.
          </p>
          <Button size="md" className="w-full" onClick={onApplied}>
            View my applications
          </Button>
        </div>
      )}

      {step === 'wrong_role' && (
        <div className="text-center py-4 space-y-3">
          <p className="text-sm" style={{ color: 'var(--text-secondary)' }}>
            You're signed in with a non-candidate account. Applications must be submitted from a
            candidate account. Sign out and create one to continue.
          </p>
          <Link to={`/signin?returnTo=${encodeURIComponent(window.location.pathname + '?apply=1')}`}>
            <Button size="md" className="w-full" onClick={onClose}>
              Switch account
            </Button>
          </Link>
        </div>
      )}

      {step === 'role_select' && (
        <div className="space-y-3">
          <p className="text-sm" style={{ color: 'var(--text-secondary)' }}>
            Select how you&apos;d like to register for this opportunity.
          </p>
          {([
            { role: 'candidate' as ApplyRole, label: 'Direct Candidate', desc: 'Apply directly as an individual job seeker' },
            { role: 'freelancer' as ApplyRole, label: 'Freelancer', desc: 'Apply as a freelance / contract professional' },
            { role: 'vendor' as ApplyRole, label: 'Vendor / Staffing Agency', desc: 'Register as a vendor partner to submit candidates' },
          ]).map(({ role, label, desc }) => (
            <button
              key={role}
              type="button"
              className="w-full text-left rounded-lg border p-4 transition-colors"
              style={{
                borderColor: selectedRole === role ? 'var(--accent)' : 'var(--border)',
                background: selectedRole === role ? 'var(--accent-bg, var(--bg-subtle))' : 'var(--surface)',
              }}
              onClick={() => setSelectedRole(role)}
            >
              <div className="text-sm font-medium" style={{ color: 'var(--text-primary)' }}>{label}</div>
              <div className="text-xs mt-0.5" style={{ color: 'var(--text-secondary)' }}>{desc}</div>
            </button>
          ))}
          <Button
            size="md"
            className="w-full"
            onClick={() => {
              if (selectedRole === 'vendor') {
                window.location.href = `/signup?intent=vendor&returnTo=${encodeURIComponent(window.location.pathname + '?apply=1')}`;
              } else {
                setStep('choice');
              }
            }}
          >
            Continue
          </Button>
          <Button size="md" variant="secondary" className="w-full" onClick={() => { setStep('signin'); }}>
            I already have an account
          </Button>
        </div>
      )}

      {(step === 'choice' || step === 'signin' || step === 'signup') && (
        <div className="space-y-4">
          {error && (
            <div
              role="alert"
              aria-live="polite"
              className="text-xs rounded-md px-3 py-2"
              style={{
                background: 'var(--status-danger-bg, #FEF2F2)',
                color: 'var(--status-danger, #DC2626)',
              }}
            >
              {error}
            </div>
          )}

          {step === 'choice' && (
            <div className="space-y-2.5">
              <p className="text-sm" style={{ color: 'var(--text-secondary)' }}>
                {selectedRole === 'freelancer'
                  ? 'Create a freelancer account or sign in to apply.'
                  : 'Create a candidate account or sign in to apply.'}
              </p>
              <Button size="md" className="w-full" onClick={() => setStep('signup')}>
                Create account &amp; apply
              </Button>
              <Button size="md" variant="secondary" className="w-full" onClick={() => setStep('signin')}>
                I already have an account
              </Button>
              <button
                type="button"
                className="text-xs underline w-full text-center mt-1"
                style={{ color: 'var(--text-tertiary)' }}
                onClick={() => setStep('role_select')}
              >
                ← Change selection
              </button>
            </div>
          )}

          {step === 'signin' && (
            <form
              className="space-y-3"
              onSubmit={(e) => {
                e.preventDefault();
                void handleSignIn();
              }}
            >
              <Input
                label="Email"
                type="email"
                autoComplete="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                required
              />
              <Input
                label="Password"
                type="password"
                autoComplete="current-password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                required
              />
              <Button size="md" type="submit" className="w-full" disabled={loading}>
                {loading ? 'Signing in…' : 'Sign in & apply'}
              </Button>
              <button
                type="button"
                className="w-full py-2 text-xs text-center"
                style={{ color: 'var(--text-tertiary)' }}
                onClick={() => setStep('choice')}
              >
                Back
              </button>
            </form>
          )}

          {step === 'signup' && (
            <form
              className="space-y-3"
              onSubmit={(e) => {
                e.preventDefault();
                void handleSignUp();
              }}
            >
              <Input
                label="Full name"
                autoComplete="name"
                value={fullName}
                onChange={(e) => setFullName(e.target.value)}
                required
              />
              <Input
                label="Email"
                type="email"
                autoComplete="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                required
              />
              <Input
                label="Password"
                type="password"
                autoComplete="new-password"
                hint="At least 8 characters"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                minLength={8}
                required
              />
              <OnboardingFields kind="candidate" value={onboarding} onChange={setOnboarding} />
              <Button size="md" type="submit" className="w-full" disabled={loading}>
                {loading ? 'Creating account…' : 'Create account & apply'}
              </Button>
              {error && (
                <Button type="button" variant="outline" className="w-full" onClick={() => {
                  setError(null);
                  setStep('signin');
                }}>
                  Sign in &amp; apply
                </Button>
              )}
              <button
                type="button"
                className="w-full py-2 text-xs text-center"
                style={{ color: 'var(--text-tertiary)' }}
                onClick={() => setStep('choice')}
              >
                Back
              </button>
            </form>
          )}
        </div>
      )}
    </Dialog>
  );
};

export default PublicJobPage;
