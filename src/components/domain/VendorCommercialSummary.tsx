import React from 'react';
import { parseRequirementMeta } from '../../lib/enterpriseLifecycle';
import { readCommercial, splitCharge } from '../../lib/vendorCommercials';
import type { Requirement } from '../../types/db';
type CommissionDetails = Pick<Requirement, 'id' | 'client_org_id' | 'currency' | 'vendor_visible_budget' | 'vendor_charge_pct' | 'employment_type'>;

/** Shows the vendor's agreed fee for both current and legacy requirements. */
export function VendorCommercialSummary({ requirement, compact = false, factRow = false }: { requirement: CommissionDetails; compact?: boolean; factRow?: boolean }) {
  const meta = parseRequirementMeta(requirement);
  const config = readCommercial(meta.commercial);
  if (!config && requirement.vendor_charge_pct == null) return null;
  const fee = config ? splitCharge(config).vendor : requirement.vendor_charge_pct;
  const formatted = !config
    ? `${fee}%${requirement.employment_type === 'full_time' ? ' of CTC' : ''}`
    : config.mode === 'percentage' ? `${fee}%` : `${meta.baseCurrency} ${Number(fee).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;
  const taxLabel = !config ? '' : config.tax === 'inclusive' ? `+ GST (${config.gstPercent}%)` : 'without GST';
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
  const hasCommercial = Boolean(readCommercial(meta.commercial));
  if (!meta.paymentTerms && !hasCommercial && requirement.vendor_charge_pct == null) return null;
  return <section className="rounded-lg border border-[var(--border)] bg-[var(--bg-subtle)] p-3.5 space-y-2">
    <h3 className="text-[12px] font-semibold uppercase tracking-wider text-[var(--text-secondary)]">Payment terms &amp; notes</h3>
    <dl className="divide-y divide-[var(--border)]">
      {hasCommercial ? <VendorCommercialSummary requirement={requirement} factRow /> : requirement.vendor_charge_pct != null ? <div className="flex justify-between gap-3 py-2">
        <dt className="text-sm text-[var(--text-secondary)]">Vendor service fee</dt>
        <dd className="text-right font-mono font-semibold">{requirement.vendor_charge_pct}%{requirement.employment_type === 'full_time' ? ' of CTC' : ''}</dd>
      </div> : null}
      {meta.paymentTerms && <div className="flex items-start justify-between gap-3 py-2">
        <dt className="text-sm text-[var(--text-secondary)]">Payment terms</dt>
        <dd className="min-w-0 max-w-[65%] whitespace-pre-wrap break-words text-right font-medium">{meta.paymentTerms}</dd>
      </div>}
    </dl>
  </section>;
}
