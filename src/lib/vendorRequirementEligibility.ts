import { getSavedRequirementCategory, REQUIREMENT_CATEGORY_LABEL } from './requirementCategory';

export interface VendorRequirementCapabilities {
  staffing_capabilities?: string[] | null;
  engagement_models?: string[] | null;
}

const engagementModels: Partial<Record<string, string>> = {
  full_time: 'FTE',
  contract: 'C2C',
  contract_to_hire: 'C2H',
};

/** Mirrors SQL 51: unclassified requirements are ineligible. */
export function matchesVendorCapabilities(
  requirement: { currency?: string | null; employment_type?: string | null },
  capabilities: VendorRequirementCapabilities,
): boolean {
  const category = getSavedRequirementCategory(requirement.currency);
  const model = engagementModels[requirement.employment_type ?? ''];
  return Boolean(category && model &&
    capabilities.staffing_capabilities?.includes(REQUIREMENT_CATEGORY_LABEL[category]) &&
    capabilities.engagement_models?.includes(model));
}
