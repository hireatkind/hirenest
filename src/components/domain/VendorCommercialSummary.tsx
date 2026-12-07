import React from 'react';
import { parseRequirementMeta } from '../../lib/enterpriseLifecycle';
import { readCommercial, splitCharge, splitCommercial } from '../../lib/vendorCommercials';
import type { Requirement } from '../../types/db';
export function VendorCommercialSummary({ requirement, compact = false }: { requirement: Requirement; compact?: boolean }) {
  const meta = parseRequirementMeta(requirement);
  const config = readCommercial(meta.commercial);
  const money = (n: bigint) => `${meta.baseCurrency} ${(Number(n) / 100).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  if (compact) return config ? <p className="mt-1 whitespace-normal break-words text-sm font-medium text-[var(--text-primary)]">Service charge: {config.charge}{config.mode === 'percentage' ? '%' : ` ${meta.baseCurrency}`} · {config.tax === 'inclusive' ? 'With GST' : 'Without GST'} ({config.gstPercent}%)</p> : null;
  return <div className="space-y-1 text-sm break-words">
    {meta.budgetTax && <p className="font-medium">Budget: {meta.budgetTax === 'inclusive' ? 'With GST' : 'Without GST'}</p>}
    {config && (() => {
      const shares = splitCharge(config);
      const suffix = config.mode === 'percentage' ? '%' : ` ${meta.baseCurrency}`;
      const invoice = config.mode === 'fixed' ? splitCommercial(config) : null;
      return <>
        <p className="font-semibold">Service charge: {config.charge}{suffix} · {config.tax === 'inclusive' ? 'With GST' : 'Without GST'} ({config.gstPercent}%)</p>
        {invoice ? <>
          <p>Vendor: {money(invoice.vendor)} · HireNest: {money(invoice.hirenest)} (excluding GST)</p>
          <p>Net: {money(invoice.net)} · GST: {money(invoice.gst)} · Total: {money(invoice.gross)}</p>
        </> : <p>Vendor: {shares.vendor}% · HireNest: {shares.hirenest}%{config.tax === 'inclusive' ? ' of quoted amount; GST is removed before distributing revenue' : ' of agreed commercial base, excluding GST'}</p>}
      </>;
    })()}
  </div>;
}
