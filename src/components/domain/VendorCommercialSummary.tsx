import React from 'react';
import { parseRequirementMeta } from '../../lib/enterpriseLifecycle';
import { readCommercial, splitCharge } from '../../lib/vendorCommercials';
import type { Requirement } from '../../types/db';
/** Public commercial presentation: the vendor's agreed fee only. */
export function VendorCommercialSummary({ requirement, compact = false, factRow = false }: { requirement: Requirement; compact?: boolean; factRow?: boolean }) {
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
