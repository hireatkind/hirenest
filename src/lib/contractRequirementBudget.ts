import type { BudgetMode, BudgetUnit } from './enterpriseLifecycle';

type ContractQuoteUnit = Exclude<BudgetUnit, 'LPA'>;

export interface ContractRequirementQuote {
  unit: ContractQuoteUnit;
  mode: BudgetMode;
  minimum: number;
  maximum: number;
}

export function usesContractBudgetQuote(
  employmentType: string | null | undefined,
  unit: BudgetUnit | null,
  currency: string,
): unit is ContractQuoteUnit {
  return (employmentType === 'contract' || employmentType === 'contract_to_hire')
    && (unit === 'LPM' || unit === 'KPM' || unit === 'HOURLY')
    && currency === 'INR';
}
