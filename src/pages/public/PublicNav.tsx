import React from 'react';
import { Link } from 'react-router-dom';

export const PUBLIC_FONT = "'Plus Jakarta Sans', var(--font-sans)";

export const PublicNav: React.FC<{ tone?: 'light' | 'dark' }> = ({ tone = 'light' }) => (
  <nav className={`sticky top-0 z-30 border-b backdrop-blur ${tone === 'dark' ? 'border-white/10 bg-[#0B1422]/95' : 'border-slate-200 bg-white/95'}`}>
    <div className="mx-auto flex max-w-6xl items-center justify-between px-5 py-3 sm:px-8">
      <Link to="/" className="flex items-center gap-2.5">
        <span className="flex h-9 w-9 items-center justify-center rounded-[10px] bg-[#183B70] text-sm font-extrabold text-white">
          H
        </span>
        <span className={`text-[15px] font-bold tracking-[-0.03em] ${tone === 'dark' ? 'text-white' : 'text-[#12263F]'}`}>HireNest</span>
      </Link>
      <div className="flex items-center gap-2">
        <Link
          to="/jobs"
          className={`hidden min-h-10 items-center rounded-md px-3 text-[13px] font-medium transition-colors sm:inline-flex ${tone === 'dark' ? 'text-slate-300 hover:text-white' : 'text-slate-600 hover:text-[#1D4ED8]'}`}
        >
          All jobs
        </Link>
        <Link
          to="/signin"
          className={`inline-flex min-h-10 items-center rounded-md border px-4 text-[13px] font-semibold transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-400 ${tone === 'dark' ? 'border-slate-600 text-white hover:border-slate-400 hover:bg-white/10' : 'border-slate-300 text-[#172B46] hover:border-slate-400 hover:bg-slate-50 focus-visible:outline-blue-600'}`}
        >
          Sign in
        </Link>
      </div>
    </div>
  </nav>
);
