import React, { useState } from 'react';
import { Link } from 'react-router-dom';
import { ArrowUpRight, BrainCircuit, BriefcaseBusiness, ChartNoAxesCombined, FileSearch, MessagesSquare, Sparkles, Bot, Landmark } from 'lucide-react';
import { Button, PageHeader } from '../../components/ui/kit';
import { parseResumeFile, type ParsedCandidateResume } from '../../lib/resumeParser';
import { useAuth } from '../../auth/AuthProvider';
import { sendGeneralStaffingChat } from '../../api/ai';

type BriefKind = 'leads' | 'revenue';
type BusyTool = BriefKind | 'assistant' | null;
const workflows = [
  { title: 'AI Lead & Opportunity Intelligence', detail: 'Spot the next action from your active enquiries, requirements and pipeline.', icon: BriefcaseBusiness, roles: ['admin','client_manager','client_member','vendor_admin','vendor_recruiter'], kind: 'leads' as BriefKind },
  { title: 'AI Resume Intelligence', detail: 'Parse a resume and review extracted candidate evidence.', icon: FileSearch, roles: ['admin','recruiter','client_manager','client_member','vendor_admin','vendor_recruiter','candidate'] },
  { title: 'AI Talent Matching', detail: 'Review matches and their deterministic evidence. AI never changes the score.', icon: BrainCircuit, roles: ['admin','recruiter','client_manager','client_member','vendor_admin','vendor_recruiter','candidate'] },
  { title: 'AI Screening & Shortlisting', detail: 'Prepare validation questions for resume and job criteria gaps.', icon: MessagesSquare, roles: ['admin','recruiter','client_manager','client_member','vendor_admin','vendor_recruiter'] },
  { title: 'AI Interview Intelligence', detail: 'Open interviews, reports and evidence for your workspace.', icon: Sparkles, roles: ['admin','recruiter','client_manager','client_member','candidate'] },
  { title: 'AI Recruitment Assistant', detail: 'Ask Gemini about recruiting workflows, job descriptions and interview preparation.', icon: Bot, roles: ['recruiter','client_manager','client_member','vendor_admin','vendor_recruiter'] },
  { title: 'AI Revenue Intelligence', detail: 'Find operational opportunities in your own pipeline data.', icon: ChartNoAxesCombined, roles: ['admin','client_manager','client_member','vendor_admin','vendor_recruiter','candidate'], kind: 'revenue' as BriefKind },
  { title: 'AI Workforce & Founder Intelligence', detail: 'Review platform operations, organisation activity and executive dashboards.', icon: Landmark, roles: ['admin'] },
];

export const AiWorkforcePage: React.FC = () => {
  const { profile } = useAuth();
  const prefix = profile?.role === 'admin' ? '/admin' : profile?.role === 'recruiter' ? '/recruiter' : profile?.role?.startsWith('vendor_') ? '/vendor' : profile?.role?.startsWith('client_') ? '/client' : '/candidate';
  const workflowPath = (title: string) => {
    if (title.includes('Workforce & Founder')) return '/admin/ceo';
    if (title.includes('Talent Matching')) return profile?.role?.startsWith('client_') ? '/client/candidates' : profile?.role === 'candidate' ? '/candidate' : profile?.role?.startsWith('vendor_') ? '/vendor/matches' : `${prefix}/requirements`;
    if (title.includes('Screening')) return profile?.role?.startsWith('client_') ? '/client/candidates' : `${prefix}/submissions`;
    if (title.includes('Interview')) return profile?.role === 'candidate' ? '/candidate/applications' : `${prefix}/interviews`;
    if (title.includes('Resume')) return profile?.role === 'candidate' ? '/candidate/profile' : `${prefix}/candidates`;
    if (title.includes('Lead')) return profile?.role === 'admin' ? '/admin/early-access' : `${prefix}/requirements`;
    return prefix;
  };
  const [busy, setBusy] = useState<BusyTool>(null);
  const [resumeBusy, setResumeBusy] = useState(false);
  const [parsedResume, setParsedResume] = useState<ParsedCandidateResume | null>(null);
  const [brief, setBrief] = useState<{ kind: BriefKind; text: string } | null>(null);
  const [assistantPrompt, setAssistantPrompt] = useState('');
  const [assistantReply, setAssistantReply] = useState('');
  const [error, setError] = useState('');
  const generate = async (kind: BriefKind) => {
    setBusy(kind); setError('');
    try {
      const response = await fetch('/api/ai-workforce/insights', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ kind }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || 'Could not generate the brief.');
      setBrief({ kind, text: data.brief });
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'Could not generate the brief.'); }
    finally { setBusy(null); }
  };
  const parseResume = async (file?: File) => {
    if (!file) return;
    setResumeBusy(true); setError(''); setParsedResume(null);
    try { setParsedResume(await parseResumeFile(file)); }
    catch (cause) { setError(cause instanceof Error ? cause.message : 'Could not parse this resume.'); }
    finally { setResumeBusy(false); }
  };
  const askAssistant = async () => {
    if (!assistantPrompt.trim() || busy) return;
    setBusy('assistant'); setError('');
    try { const answer = await sendGeneralStaffingChat([{ role: 'user', text: assistantPrompt.trim() }]); setAssistantReply(answer.text || 'No response returned.'); }
    catch (cause) { setError(cause instanceof Error ? cause.message : 'Assistant is unavailable.'); }
    finally { setBusy(null); }
  };
  return <div className="space-y-6">
    <PageHeader title="AI workforce" description="Eight shared AI services, with tools for your role and workspace." />
    <section className="rounded-[12px] border border-[var(--border)] bg-[var(--surface)] p-5">
      <h2 className="text-[18px] font-semibold">Resume Intelligence</h2>
      <p className="mt-1 text-[13px] text-[var(--text-secondary)]">Parse a resume to review extracted experience and skills. This preview does not save the candidate or resume.</p>
      <label className="mt-4 inline-flex cursor-pointer items-center rounded-md bg-[#1D5FD1] px-4 py-2.5 text-[13px] font-medium text-white">
        {resumeBusy ? 'Reading resume…' : 'Choose PDF or DOCX'}
        <input className="sr-only" type="file" accept=".pdf,.doc,.docx" disabled={resumeBusy} onChange={(e) => { void parseResume(e.target.files?.[0]); e.currentTarget.value = ''; }} />
      </label>
      {parsedResume && <div className="mt-4 grid gap-3 rounded-lg bg-[var(--bg-subtle)] p-4 sm:grid-cols-2">
        <p><strong>Role:</strong> {parsedResume.current_title || 'Not found'}</p><p><strong>Experience:</strong> {parsedResume.total_experience_years} years</p>
        <p className="sm:col-span-2"><strong>Skills:</strong> {parsedResume.skills.join(', ') || 'No skills found'}</p>
        <p className="sm:col-span-2"><strong>Summary:</strong> {parsedResume.summary || 'Not found'}</p>
        <p className="text-[12px] text-[var(--text-secondary)] sm:col-span-2">Source: {parsedResume.parseSource === 'ai_and_document' ? 'Gemini + document text' : 'Document text fallback'} · Personal contact details are hidden in this preview.</p>
      </div>}
    </section>
    <section className="overflow-hidden rounded-[16px] bg-[#10182d] px-5 py-7 text-white sm:px-8 sm:py-9">
      <div className="max-w-2xl"><p className="text-[12px] font-semibold tracking-[0.14em] text-emerald-300">HIRENESTOS INTELLIGENCE</p>
        <h2 className="mt-3 text-[28px] font-semibold leading-tight sm:text-[38px]">From first enquiry to final interview.</h2>
        <p className="mt-3 text-[14px] leading-6 text-slate-300">Gemini assists with analysis and writing. Recruiters make decisions; candidate matching scores follow the deterministic rules.</p>
      </div>
    </section>
    <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
      {workflows.filter((flow) => flow.roles.includes(profile?.role || '')).map((flow) => <article key={flow.title} className="flex min-w-0 flex-col rounded-[12px] border border-[var(--border)] bg-[var(--surface)] p-5">
        <flow.icon className="h-6 w-6 text-[#1D5FD1]" aria-hidden="true" />
        <h3 className="mt-4 text-[17px] font-semibold text-[var(--text-primary)]">{flow.title}</h3>
        <p className="mt-2 flex-1 text-[13px] leading-5 text-[var(--text-secondary)]">{flow.detail}</p>
        <div className="mt-5 flex flex-wrap gap-2">
          <Link to={workflowPath(flow.title)} className="inline-flex min-h-9 items-center gap-1 rounded-md border border-[var(--border)] px-3 py-2 text-[12px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-subtle)]">Open workspace <ArrowUpRight className="h-3.5 w-3.5" /></Link>
          {flow.kind && <Button size="sm" onClick={() => generate(flow.kind!)} disabled={busy !== null}>{busy === flow.kind ? 'Generating…' : 'Generate insight'}</Button>}
          {flow.title === 'AI Recruitment Assistant' && <Button size="sm" onClick={() => document.getElementById('ai-recruitment-assistant')?.scrollIntoView({ behavior: 'smooth' })}>Ask assistant</Button>}
        </div>
      </article>)}
    </div>
    {workflows.some((f) => f.title === 'AI Recruitment Assistant' && f.roles.includes(profile?.role || '')) && <section id="ai-recruitment-assistant" className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-5"><h2 className="text-lg font-semibold">AI Recruitment Assistant</h2><div className="mt-3 flex flex-col gap-2 sm:flex-row"><input className="min-h-10 min-w-0 flex-1 rounded-md border border-[var(--border)] bg-[var(--bg)] px-3 text-sm" value={assistantPrompt} onChange={(e) => setAssistantPrompt(e.target.value)} placeholder="Ask about a recruitment workflow…"/><Button onClick={askAssistant} disabled={!assistantPrompt.trim() || busy !== null}>{busy === 'assistant' ? 'Thinking…' : 'Ask Gemini'}</Button></div>{assistantReply && <p className="mt-3 whitespace-pre-wrap text-sm leading-6">{assistantReply}</p>}</section>}
    {error && <p role="alert" className="rounded-md border border-red-200 bg-red-50 p-3 text-[13px] text-red-800">{error}</p>}
    {brief && <section className="rounded-[12px] border border-[var(--border)] bg-[var(--surface)] p-5" aria-live="polite">
      <h3 className="text-[17px] font-semibold">{brief.kind === 'leads' ? 'Enquiry opportunities' : 'Revenue opportunities'}</h3>
      <p className="mt-1 text-[12px] text-[var(--text-secondary)]">Gemini suggestions based on HireNest data. Verify before acting.</p>
      <div className="mt-4 whitespace-pre-wrap text-[14px] leading-6 text-[var(--text-primary)]">{brief.text}</div>
    </section>}
  </div>;
};
