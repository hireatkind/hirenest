import React from 'react';
import { splitCharge, type VendorCommercial } from '../../lib/vendorCommercials';
import type { AppRole } from '../../types/db';
import { Input, Select } from '../ui/kit';

interface Props {
  role: AppRole;
  isEditing: boolean;
  currency: string;
  legacyFee?: number | null;
  value: VendorCommercial | null;
  onChange: (value: VendorCommercial | null) => void;
}

export function canConfigureRequirementCommission(role: AppRole, isEditing: boolean) {
  return role === 'admin' || role === 'recruiter' || (role === 'client_manager' && !isEditing);
}

export function RequirementCommissionFields({ role, isEditing, currency, legacyFee, value, onChange }: Props) {
  if (!canConfigureRequirementCommission(role, isEditing)) return null;
  const clientFee = role === 'client_manager';
  const hasSplit = !clientFee && Number(value?.vendorPercent) !== 100;
  const amountLabel = hasSplit ? 'Total service charge' : 'Vendor service fee';
  const unit = value?.mode === 'percentage' ? '%' : ` ${currency}`;
  let preview: ReturnType<typeof splitCharge> | null = null;
  if (value?.charge) {
    try { preview = splitCharge(value); } catch { /* The save handler validates the fee. */ }
  }

  return (
    <section className="space-y-3 rounded-lg border border-[var(--border)] bg-[var(--bg-subtle)] p-4">
      <h3 className="font-semibold">Vendor commission</h3>
      {!value && legacyFee != null && <p className="text-sm">Current vendor fee is {legacyFee}% of CTC.</p>}
      <div className="grid gap-3 sm:grid-cols-2">
        <Select
          label="Commission type"
          value={value?.mode || ''}
          options={[
            { value: '', label: legacyFee != null ? 'Keep existing fee' : 'No commission set' },
            { value: 'percentage', label: 'Percentage' },
            { value: 'fixed', label: 'Fixed amount' },
          ]}
          onChange={(event) => {
            const mode = event.target.value;
            if (mode !== 'percentage' && mode !== 'fixed') { onChange(null); return; }
            onChange({
              version: 1,
              mode,
              charge: '',
              vendorPercent: clientFee ? '100' : (value?.vendorPercent ?? '50'),
              gstPercent: value?.gstPercent ?? '18',
              tax: value?.tax ?? 'exclusive',
            });
          }}
        />
        {value && <>
          <Input
            label={`${amountLabel} (${value.mode === 'percentage' ? '%' : currency})`}
            type="number"
            required
            min={0}
            max={value.mode === 'percentage' ? 100 : undefined}
            step={value.mode === 'percentage' ? '0.000001' : '0.01'}
            value={value.charge}
            onChange={(event) => onChange({ ...value, charge: event.target.value })}
          />
          <Select
            label="Commission GST treatment"
            value={value.tax}
            options={[{ value: 'inclusive', label: 'With GST' }, { value: 'exclusive', label: 'Without GST' }]}
            onChange={(event) => onChange({ ...value, tax: event.target.value === 'inclusive' ? 'inclusive' : 'exclusive' })}
          />
          <Input
            label="Commission GST rate (%)"
            type="number"
            min={0}
            max={100}
            step="0.01"
            required
            value={value.gstPercent}
            onChange={(event) => onChange({ ...value, gstPercent: event.target.value })}
          />
        </>}
      </div>
      {preview && hasSplit && <p className="text-sm font-medium">Vendor: {preview.vendor}{unit} · HireNest: {preview.hirenest}{unit}</p>}
    </section>
  );
}
