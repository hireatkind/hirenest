export type RegistrationKind = "candidate" | "client" | "vendor";
export const NOTICE_OPTIONS = [
  { value: "immediate", label: "Immediate Joiner" },
  { value: "15_30", label: "15–30 Days" },
  { value: "30_plus", label: "30 Days+" },
  { value: "serving", label: "Serving Notice Period" },
];
export interface OnboardingDetails {
  phone: string;
  designation: string;
  department: string;
  business_role: string;
  location: string;
  current_company: string;
  employment_type: string;
  current_ctc: string;
  expected_ctc: string;
  expected_ctc_reason: string;
  notice_period: string;
  last_working_day: string;
  expected_joining_date: string;
  joining_availability: string;
  current_rate: string;
  expected_rate: string;
  currency: string;
  rate_period: string;
  company_website: string;
  company_location: string;
  industry: string;
  business_classification: string;
  staffing_capabilities: string[];
  engagement_models: string[];
}
export const emptyOnboarding: OnboardingDetails = {
  phone: "",
  designation: "",
  department: "",
  business_role: "",
  location: "",
  current_company: "",
  employment_type: "FTE",
  current_ctc: "",
  expected_ctc: "",
  expected_ctc_reason: "",
  notice_period: "",
  last_working_day: "",
  expected_joining_date: "",
  joining_availability: "",
  current_rate: "",
  expected_rate: "",
  currency: "INR",
  rate_period: "month",
  company_website: "",
  company_location: "",
  industry: "",
  business_classification: "",
  staffing_capabilities: [],
  engagement_models: [],
};
export function cleanOnboarding(d: OnboardingDetails, kind: RegistrationKind) {
  const out: Record<string, unknown> = Object.fromEntries(
    Object.entries(d).map(([k, v]) => [
      k,
      typeof v === "string" ? v.trim() || null : v,
    ]),
  );
  if (kind === "candidate") {
    for (const key of [
      "department",
      "business_role",
      "company_website",
      "company_location",
      "industry",
      "business_classification",
      "staffing_capabilities",
      "engagement_models",
    ])
      delete out[key];
    if (d.employment_type === "FTE") {
      for (const key of ["current_rate", "expected_rate", "rate_period"])
        out[key] = null;
    } else
      for (const key of [
        "current_ctc",
        "expected_ctc",
        "expected_ctc_reason",
        "notice_period",
        "last_working_day",
      ])
        out[key] = null;
  } else
    for (const key of [
      "location",
      "current_company",
      "employment_type",
      "current_ctc",
      "expected_ctc",
      "expected_ctc_reason",
      "notice_period",
      "last_working_day",
      "expected_joining_date",
      "joining_availability",
      "current_rate",
      "expected_rate",
      "currency",
      "rate_period",
    ])
      delete out[key];
  return out;
}
export function validateOnboarding(
  d: OnboardingDetails,
  kind: RegistrationKind,
) {
  if (d.phone.replace(/\D/g, "").length < 7)
    throw new Error("Enter a valid mobile number.");
  if (kind === "candidate") {
    if (!d.location.trim()) throw new Error("Current location is required.");
    validateCandidateEmployment(d);
  } else {
    if (
      !d.designation.trim() ||
      !d.department.trim() ||
      !d.company_location.trim() ||
      !d.industry.trim()
    )
      throw new Error(
        "Complete designation, department, company location and industry.",
      );
    if (d.company_website && !/^https?:\/\//i.test(d.company_website))
      throw new Error("Company website must start with https:// or http://.");
    if (
      kind === "vendor" &&
      (!d.staffing_capabilities.length || !d.engagement_models.length || d.staffing_capabilities.some((v)=>!['IT','Non-IT'].includes(v)) || d.engagement_models.some((v)=>!['FTE','C2C','C2H'].includes(v)))
    )
      throw new Error(
        "Select staffing capabilities and supported engagement models.",
      );
  }
}

export function candidateEmploymentPayload(value: OnboardingDetails) {
  const payload = cleanOnboarding(value, "candidate");
  for (const key of ["phone", "designation", "location"]) delete payload[key];
  return payload;
}

export function validateCandidateEmployment(d: OnboardingDetails, requireCompensation = false) {
  if (!['FTE', 'C2C', 'C2H'].includes(d.employment_type)) throw new Error('Choose FTE, C2C or C2H.');
  const isFte = d.employment_type === 'FTE';
  const amounts = isFte ? [d.current_ctc, d.expected_ctc] : [d.current_rate, d.expected_rate];
  if (requireCompensation && amounts.some((amount) => !amount.trim())) {
    throw new Error(isFte ? 'Enter current and expected annual CTC.' : 'Enter current and expected contract rates.');
  }
  if (requireCompensation && !/^[A-Z]{3}$/.test(d.currency.trim())) {
    throw new Error('Enter a three-letter currency code.');
  }
  if (requireCompensation && !isFte && !['hour', 'day', 'month', 'year'].includes(d.rate_period)) {
    throw new Error('Choose the contract rate period.');
  }
  for (const amount of amounts) {
    if (amount.trim() && (!Number.isFinite(Number(amount)) || Number(amount) < 0)) throw new Error('Salary and rates must be non-negative numbers.');
    if (requireCompensation && !/^\d+(\.\d{1,2})?$/.test(amount.trim())) {
      throw new Error('Enter compensation with up to two decimal places.');
    }
  }
  if (d.employment_type === 'FTE' && d.notice_period === 'serving' && !d.last_working_day) throw new Error('Enter the last working day when serving notice.');
  if (requiresExpectedCtcReason(d) && !d.expected_ctc_reason?.trim()) {
    throw new Error('Expected CTC is more than 45% above current CTC. Enter a reason in the salary increase field.');
  }
}

export function requiresExpectedCtcReason(d: OnboardingDetails): boolean {
  const current = Number(d.current_ctc);
  const expected = Number(d.expected_ctc);
  return d.employment_type === 'FTE' && Number.isFinite(current) && current > 0
    && Number.isFinite(expected) && expected > Math.round((current * 1.45 + Number.EPSILON) * 100) / 100;
}
