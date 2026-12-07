import React from 'react';
import { parseRequirementMeta } from '../../lib/enterpriseLifecycle';
import { readCommercial, splitCharge } from '../../lib/vendorCommercials';
import type { Requirement } from '../../types/db';
/** Public commercial presentation: the vendor's agreed fee only. */
export function VendorCommercialSummary({ requirement, compact = false, factRow = false }: { requirement: Requirement; compact?: boolean; factRow?: boolean }) {
  if (requirement.employment_type !== 'full_time') return null;
  const meta = parseRequirementMeta(requirement);
  const config = readCommercial(meta.commercial);
  if (!config) return null;
  const fee = splitCharge(config).vendor;
  const formatted = config.mode === 'percentage' ? `${fee}%` : `${meta.baseCurrency} ${Number(fee).toLocaleString('en-IN', {maximumFractionDigits:2})}`;
  const taxLabel = config.tax === 'inclusive' ? `+ GST (${config.gstPercent}%)` : 'without GST';
  if (factRow) return <div className="flex items-start justify-between gap-3 py-2">
    <dt className="min-w-0 text-[12px] text-[var(--text-secondary)]">Vendor service fee</dt>
    <dd className="min-w-0 max-w-[65%] break-words text-right font-mono font-semibold tabular-nums text-[var(--text-primary)]">{formatted} {taxLabel}</dd>
  </div>;
  return <p className={`${compact ? 'mt-1' : ''} whitespace-normal break-words text-sm font-medium text-[var(--text-primary)]`}>
    Vendor service fee: {formatted} {taxLabel}
  </p>;
}

export function VendorPaymentTermsCard({ requirement }: { requirement: Requirement }) {
  const meta = parseRequirementMeta(requirement);
  const isFte = requirement.employment_type === 'full_time';
  const hasCommercial = isFte && Boolean(readCommercial(meta.commercial));
  const legacyFee = isFte ? requirement.vendor_charge_pct : null;
  if (!meta.paymentTerms && !hasCommercial && legacyFee == null) return null;
  return <section className="rounded-lg border border-[var(--border)] bg-[var(--bg-subtle)] p-3.5 space-y-2">
    <h3 className="text-[12px] font-semibold uppercase tracking-wider text-[var(--text-secondary)]">Payment terms &amp; notes</h3>
    <dl className="divide-y divide-[var(--border)]">
      {hasCommercial ? <VendorCommercialSummary requirement={requirement} factRow /> : legacyFee != null ? <div className="flex justify-between gap-3 py-2">
        <dt className="text-sm text-[var(--text-secondary)]">Vendor service fee</dt>
        <dd className="text-right font-mono font-semibold">{legacyFee}% of CTC</dd>
      </div> : null}
      {meta.paymentTerms && <div className="flex items-start justify-between gap-3 py-2">
        <dt className="text-sm text-[var(--text-secondary)]">Payment terms</dt>
        <dd className="min-w-0 max-w-[65%] whitespace-pre-wrap break-words text-right font-medium">{meta.paymentTerms}</dd>
      </div>}
    </dl>
  </section>;
}
