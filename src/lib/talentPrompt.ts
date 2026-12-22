export const MAX_TALENT_PROMPT_LENGTH = 500;

export type TalentSearchCriteria = {
  terms: string[];
  location: string;
  minYears: number | null;
  maxYears: number | null;
  engagement: '' | 'FTE' | 'C2C' | 'C2H';
  immediate: boolean;
};

const knownLocations = [
  ['Bengaluru', 'Bengaluru|Bangalore'],
  ['Mumbai', 'Mumbai|Bombay'],
  ['Hyderabad', 'Hyderabad|Secunderabad'],
  ['Delhi NCR', 'Delhi NCR|New Delhi|Delhi'],
  ['Gurugram', 'Gurugram|Gurgaon'],
  ['Noida', 'Greater Noida|Noida'],
  ['Pune', 'Pune'],
  ['Chennai', 'Chennai|Madras'],
  ['Kolkata', 'Kolkata|Calcutta'],
  ['Ahmedabad', 'Ahmedabad'],
  ['Kochi', 'Kochi|Cochin'],
  ['Indore', 'Indore'],
  ['Jaipur', 'Jaipur'],
  ['London', 'London'],
  ['Singapore', 'Singapore'],
  ['Dubai', 'Dubai'],
] as const;
const filler = new Set((
  'find show search look looking need give me us some people person profile profiles candidate candidates suitable ' +
  'for the a an to with who has have had that and or in at based located should must around of on from is are be been ' +
  'experience experienced years yr yrs minimum maximum immediate immediately join joiner joiners available availability'
).split(' '));

function normalizeTerms(value: string) {
  return value.toLowerCase()
    .replace(/c\+\+/g, 'cplusplus')
    .replace(/c#/g, 'csharp')
    .replace(/\.net\b/g, 'dotnet')
    .replace(/\bnode\.js\b/g, 'nodejs')
    .replace(/\breact\.js\b/g, 'react')
    .match(/[\p{L}][\p{L}\p{N}]*/gu) ?? [];
}

export function talentTermLabel(term: string) {
  return ({ cplusplus: 'C++', csharp: 'C#', dotnet: '.NET', nodejs: 'Node.js' } as Record<string, string>)[term] ?? term;
}

export function parseTalentPrompt(prompt: string): TalentSearchCriteria {
  let remaining = prompt.trim();
  let location = '';
  for (const [label, names] of knownLocations) {
    const pattern = new RegExp(`\\b(?:in|based in|located in|current location\\s*:)\\s+(?:${names})\\b`, 'i');
    if (!pattern.test(remaining)) continue;
    location = label;
    remaining = remaining.replace(pattern, ' ');
    break;
  }
  if (!location) {
    const quotedLocation = /\b(?:in|based in|located in)\s+["“]([^"”]{2,80})["”]/i;
    location = remaining.match(quotedLocation)?.[1].trim() ?? '';
    remaining = remaining.replace(quotedLocation, ' ');
  }
  if (!location) {
    const city = /\bin\s+([\p{Lu}][\p{L}-]*(?:\s+[\p{Lu}][\p{L}-]*){0,3})(?=\s+(?:with|who|for|and)\b|[,.;]|$)/u;
    location = remaining.match(city)?.[1] ?? '';
    remaining = remaining.replace(city, ' ');
  }

  let minYears: number | null = null;
  let maxYears: number | null = null;
  const experienceRange = /\b(\d+(?:\.\d+)?)\s*(?:–|—|-|to)\s*(\d+(?:\.\d+)?)\s*(?:years?|yrs?)\b(?!\s+old)/i;
  const maximum = /\b(?:up to|at most|maximum(?: of)?)\s+(\d+(?:\.\d+)?)\s*(?:years?|yrs?)\b(?!\s+old)/i;
  const minimum = /\b(?:(?:at least|minimum(?: of)?)\s+)?(\d+(?:\.\d+)?)\s*\+?\s*(?:years?|yrs?)\b(?!\s+old)/i;
  const range = remaining.match(experienceRange);
  const upper = remaining.match(maximum);
  const lower = remaining.match(minimum);
  if (range) {
    minYears = Number(range[1]);
    maxYears = Number(range[2]);
    remaining = remaining.replace(experienceRange, ' ');
  } else if (upper) {
    maxYears = Number(upper[1]);
    remaining = remaining.replace(maximum, ' ');
  } else if (lower) {
    minYears = Number(lower[1]);
    remaining = remaining.replace(minimum, ' ');
  }
  const employment = /\b(FTE|C2C|C2H|full[ -]?time|contract[ -]to[ -]hire|corp[ -]to[ -]corp)\b/i;
  const model = remaining.match(employment)?.[0].toUpperCase();
  const engagement = model?.startsWith('FULL') ? 'FTE' : model?.startsWith('CONTRACT') ? 'C2H'
    : model?.startsWith('CORP') ? 'C2C' : model === 'FTE' || model === 'C2C' || model === 'C2H' ? model : '';
  if (engagement) remaining = remaining.replace(employment, ' ');
  const immediate = /\b(?:immediate joiners?|available immediately|can join immediately|immediate availability|immediately available)\b/i;
  const isImmediate = immediate.test(remaining);
  remaining = remaining.replace(immediate, ' ');

  return {
    terms: [...new Set(normalizeTerms(remaining).filter((term) => term.length > 1 && term.length <= 48 && !filler.has(term)))].slice(0, 16),
    location,
    minYears,
    maxYears,
    engagement,
    immediate: isImmediate,
  };
}
