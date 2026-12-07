import React from 'react';
import { parseRequirementMeta } from '../../lib/enterpriseLifecycle';
import { readCommercial, splitCharge } from '../../lib/vendorCommercials';
import type { Requirement } from '../../types/db';
/** Public commercial presentation: the vendor's agreed fee only. */
export function VendorCommercialSummary({ requirement, compact = false }: { requirement: Requirement; compact?: boolean }) {
  const meta = parseRequirementMeta(requirement);
  const config = readCommercial(meta.commercial);
  if (!config) return null;
  const fee = splitCharge(config).vendor;
  const formatted = config.mode === 'percentage' ? `${fee}%` : `${meta.baseCurrency} ${Number(fee).toLocaleString('en-IN', {maximumFractionDigits:2})}`;
  return <p className={`${compact ? 'mt-1' : ''} whitespace-normal break-words text-sm font-medium text-[var(--text-primary)]`}>
    Vendor service fee: {formatted} {config.tax === 'inclusive' ? `+ GST (${config.gstPercent}%)` : 'without GST'}
  </p>;
}
