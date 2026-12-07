/**
 * IT vs Non-IT classification for requirements.
 * Derived from title + skills (no DB column needed, so it works for every existing requirement).
 */
export type RequirementCategory = 'it' | 'non_it';

export function getSavedRequirementCategory(currency?: string | null): RequirementCategory | null {
  const category = /\|cat=(it|non_it)(?:\||$)/.exec(currency || '')?.[1];
  return category === 'it' || category === 'non_it' ? category : null;
}

const IT_TITLE =
  /\b(develop(er|ment)?|engineer(ing)?|programmer|software|devops|devsecops|sre|cloud|architect|data\s*(scien(ce|tist)|analyst|engineer|model|platform|lakehouse)|analytics|machine learning|ml\b|ai\b|qa\b|sdet|tester|testing|automation|java|python|\.net|dotnet|node|react|angular|vue|full[\s-]?stack|front[\s-]?end|back[\s-]?end|mobile|android|ios|flutter|salesforce|sap|abap|oracle|servicenow|workday|mainframe|cobol|database|dba|sql|etl|bi\b|power\s*bi|tableau|network|security|cyber|infosec|identity|access management|iam|sysadmin|system administrator|it support|helpdesk|scrum master|product owner|business analyst|u[ix][\s/]?u[ix]|user experience|technical|technology|tech lead|blockchain|embedded|firmware|vlsi|platform|reliability|site reliability|confluent|flink|kafka|infrastructure)\b/i;

const NON_IT_TITLE =
  /\b(sales|business development executive|telecaller|tele\s*sales|bpo|customer (support|service|care)|call cent(er|re)|voice process|non[\s-]?voice|hr\b|human resources|talent acquisition|recruiter|payroll|accountant|accounts?|finance|auditor|tax|banking|insurance|marketing|seo|content (writer|creator)|copywriter|graphic designer|operations|logistics|supply chain|warehouse|driver|delivery|receptionist|office|executive assistant|front desk|nurse|doctor|pharma(cist)?|teacher|trainer|faculty|retail|store|merchandis|manufactur|production|mechanical|civil|electrical|quality inspector|security guard|housekeeping|chef|hotel|hospitality|legal)\b/i;

const IT_SKILL =
  /\b(java|python|javascript|typescript|react|angular|node|sql|aws|azure|gcp|docker|kubernetes|terraform|spring|\.net|c\+\+|golang|kotlin|swift|salesforce|sap|api|microservices|devops|linux|git|selenium|hadoop|spark|etl|tableau|power\s*bi|agile|jira|confluent|flink|kafka|snowflake|databricks|lakehouse|identity|iam|okta|active directory|ldap)\b/i;

export function classifyRequirement(req: {
  currency?: string | null;
  title?: string | null;
  skills?: string[] | null;
  description?: string | null;
}): RequirementCategory {
  // Explicit category chosen on the requirement form wins over any inference.
  const explicitCat = getSavedRequirementCategory(req.currency);
  if (explicitCat) return explicitCat;
  const title = req.title || '';
  const skills = Array.isArray(req.skills) ? req.skills.join(' ') : '';

  const itTitle = IT_TITLE.test(title);
  const nonItTitle = NON_IT_TITLE.test(title);
  const itSkills = IT_SKILL.test(skills);

  // A clear IT job title wins, even if a generic word like "executive" also appears.
  if (itTitle && !nonItTitle) return 'it';
  if (nonItTitle && !itTitle) return itSkills ? 'it' : 'non_it';
  if (itTitle && nonItTitle) return itSkills ? 'it' : 'non_it';

  // Neither title matched: decide on skills, then fall back to the description.
  // Default to IT since this is an IT staffing platform.
  if (itSkills) return 'it';
  if (IT_SKILL.test((req.description || '').slice(0, 1500))) return 'it';
  if (nonItTitle) return 'non_it';
  return 'it';
}

export const REQUIREMENT_CATEGORY_LABEL: Record<RequirementCategory, string> = {
  it: 'IT',
  non_it: 'Non-IT',
};

export function classifyCandidate(candidate?: {
  current_title?: string | null;
  skills?: string[] | null;
  summary?: string | null;
  parsed_data?: Record<string, unknown> | null;
} | null): RequirementCategory {
  if (!candidate) return 'it';
  const explicit = candidate.parsed_data?.domain_category as RequirementCategory | undefined;
  if (explicit === 'it' || explicit === 'non_it') return explicit;
  return classifyRequirement({
    title: candidate.current_title,
    skills: candidate.skills,
    description: candidate.summary,
  });
}
