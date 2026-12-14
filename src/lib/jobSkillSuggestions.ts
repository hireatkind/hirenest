import { extractRequirementAtomicSkills } from './matchingEngine';

const enterpriseSkills = [
  { label: 'Oracle E-Business Suite', pattern: /\boracle\s+(?:e[- ]?business\s+suite|ebs)\b/i },
  { label: 'Oracle Taleo', pattern: /\btaleo\b/i },
  { label: 'HRMS', pattern: /\bhrms\b/i },
  { label: 'PL/SQL', pattern: /\bpl\s*\/\s*sql\b/i },
];

export function suggestJobSkillsOffline(title: string, description: string): string[] {
  const text = `${title} ${description}`;
  const explicit = enterpriseSkills.filter(skill => skill.pattern.test(text)).map(skill => skill.label);
  const extracted = extractRequirementAtomicSkills({ title, description, skills: [] });
  return [...new Map([...explicit, ...extracted].map(skill => [skill.toLowerCase(), skill])).values()].slice(0, 8);
}
