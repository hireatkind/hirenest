import React, { useState } from 'react';
import { Link } from 'react-router-dom';
import { ArrowUpRight, BrainCircuit, BriefcaseBusiness, ChartNoAxesCombined, FileSearch, MessagesSquare, Sparkles } from 'lucide-react';
import { Button, PageHeader } from '../../components/ui/kit';

type BriefKind = 'leads' | 'revenue';
const workflows = [
  { title: 'AI Lead Generation', detail: 'Find follow-up opportunities in existing HireNest enquiries.', to: '/admin/early-access', icon: BriefcaseBusiness, kind: 'leads' as BriefKind },
  { title: 'AI Resume Intelligence', detail: 'Parse resumes and review extracted candidate evidence.', to: '/admin/candidates', icon: FileSearch },
  { title: 'Talent Matching', detail: 'Review deterministic matches and the evidence behind each score.', to: '/admin/requirements', icon: BrainCircuit },
  { title: 'AI Screening', detail: 'Draft validation questions for resume and JD gaps.', to: '/admin/submissions', icon: MessagesSquare },
  { title: 'AI Interview Assistant', detail: 'Run structured interviews and review generated reports.', to: '/admin/interviews', icon: Sparkles },
  { title: 'AI Revenue Intelligence', detail: 'Identify operational opportunities from live pipeline counts.', to: '/admin', icon: ChartNoAxesCombined, kind: 'revenue' as BriefKind },
];

export const AiWorkforcePage: React.FC = () => {
  const [busy, setBusy] = useState<BriefKind | null>(null);
  const [brief, setBrief] = useState<{ kind: BriefKind; text: string } | null>(null);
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
  return <div className="space-y-6">
    <PageHeader title="AI workforce" description="Six connected workflows across hiring, screening and business operations." />
    <section className="overflow-hidden rounded-[16px] bg-[#10182d] px-5 py-7 text-white sm:px-8 sm:py-9">
      <div className="max-w-2xl"><p className="text-[12px] font-semibold tracking-[0.14em] text-emerald-300">HIRENESTOS INTELLIGENCE</p>
        <h2 className="mt-3 text-[28px] font-semibold leading-tight sm:text-[38px]">From first enquiry to final interview.</h2>
        <p className="mt-3 text-[14px] leading-6 text-slate-300">Gemini assists with analysis and writing. Recruiters make decisions; candidate matching scores follow the deterministic rules.</p>
      </div>
    </section>
    <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
      {workflows.map((flow) => <article key={flow.title} className="flex min-w-0 flex-col rounded-[12px] border border-[var(--border)] bg-[var(--surface)] p-5">
        <flow.icon className="h-6 w-6 text-[#1D5FD1]" aria-hidden="true" />
        <h3 className="mt-4 text-[17px] font-semibold text-[var(--text-primary)]">{flow.title}</h3>
        <p className="mt-2 flex-1 text-[13px] leading-5 text-[var(--text-secondary)]">{flow.detail}</p>
        <div className="mt-5 flex flex-wrap gap-2">
          <Link to={flow.to} className="inline-flex min-h-9 items-center gap-1 rounded-md border border-[var(--border)] px-3 py-2 text-[12px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-subtle)]">Open workflow <ArrowUpRight className="h-3.5 w-3.5" /></Link>
          {flow.kind && <Button size="sm" onClick={() => generate(flow.kind)} disabled={busy !== null}>{busy === flow.kind ? 'Generating…' : 'Generate brief'}</Button>}
        </div>
      </article>)}
    </div>
    {error && <p role="alert" className="rounded-md border border-red-200 bg-red-50 p-3 text-[13px] text-red-800">{error}</p>}
    {brief && <section className="rounded-[12px] border border-[var(--border)] bg-[var(--surface)] p-5" aria-live="polite">
      <h3 className="text-[17px] font-semibold">{brief.kind === 'leads' ? 'Enquiry opportunities' : 'Revenue opportunities'}</h3>
      <p className="mt-1 text-[12px] text-[var(--text-secondary)]">Gemini suggestions based on HireNest data. Verify before acting.</p>
      <div className="mt-4 whitespace-pre-wrap text-[14px] leading-6 text-[var(--text-primary)]">{brief.text}</div>
    </section>}
  </div>;
};
