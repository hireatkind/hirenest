import type { BudgetMode, BudgetUnit } from './enterpriseLifecycle';

type ContractQuoteUnit = Exclude<BudgetUnit, 'LPA'>;

export interface ContractRequirementQuote {
  unit: ContractQuoteUnit;
  mode: BudgetMode;
  minimum: number;
  maximum: number;
}

export function isContractRequirement(employmentType: string | null | undefined): boolean {
  return employmentType === 'contract' || employmentType === 'contract_to_hire';
}

export function usesContractBudgetQuote(
  employmentType: string | null | undefined,
  unit: BudgetUnit | null,
  currency: string,
): unit is ContractQuoteUnit {
  return isContractRequirement(employmentType)
    && (unit === 'LPM' || unit === 'KPM' || unit === 'HOURLY')
    && currency === 'INR';
}

/** The staff form applies the same defaults as the database's client-posting calculation. */
export function defaultVendorBudgetForFixedQuote(
  unit: ContractQuoteUnit,
  clientBudget: number,
): ContractRequirementQuote | null {
  if (!Number.isFinite(clientBudget)) return null;

  // Work in hundredths of the selected unit to match the stored budget precision.
  const deductions = { LPM: 20, KPM: 2000, HOURLY: 20000 };
  const rangeWidths = { LPM: 40, KPM: 4000, HOURLY: 0 };
  const maximum = Math.round(clientBudget * 100) - deductions[unit];
  if (maximum <= 0) return null;

  const minimum = Math.max(1, maximum - rangeWidths[unit]);
  return {
    unit,
    mode: minimum === maximum ? 'fixed' : 'range',
    minimum: minimum / 100,
    maximum: maximum / 100,
  };
}
