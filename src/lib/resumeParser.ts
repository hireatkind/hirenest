export interface ParsedCandidateResume {
  full_name: string;
  current_title: string;
  email: string;
  phone: string;
  linkedin_url: string;
  location: string;
  total_experience_years: number | null;
  skills: string[];
  summary: string;
  parseSource: 'ai_and_document' | 'document_text' | 'filename_and_heuristics';
}

const CANONICAL_SKILLS: Array<{ label: string; patterns: RegExp[] }> = [
  { label: 'PostgreSQL', patterns: [/\bpostgres(?:ql)?\b/i] },
  { label: 'SQL', patterns: [/\bsql\b/i, /\bt-sql\b/i] },
  { label: 'PL/SQL', patterns: [/\bpl\/?sql\b/i] },
  { label: 'MySQL', patterns: [/\bmysql\b/i] },
  { label: 'Oracle Database', patterns: [/\boracle\b/i] },
  { label: 'MongoDB', patterns: [/\bmongodb\b/i, /\bmongo\b/i] },
  { label: 'Redis', patterns: [/\bredis\b/i] },
  { label: 'Cassandra', patterns: [/\bcassandra\b/i] },
  { label: 'DynamoDB', patterns: [/\bdynamodb\b/i] },
  { label: 'Snowflake', patterns: [/\bsnowflake\b/i] },
  { label: 'BigQuery', patterns: [/\bbigquery\b/i] },
  { label: 'Database Design', patterns: [/\bdatabase\s+design(?:er)?\b/i, /\bdb\s+design\b/i] },
  { label: 'Database Architecture', patterns: [/\b(?:database|db)\s+(?:re)?architect(?:ure)?\b/i, /\brearchitect\b/i] },
  { label: 'Data Modeling', patterns: [/\bdata\s+model(?:l?ing)?\b/i, /\berd\b/i, /\bschema\s+design\b/i] },
  { label: 'Performance Tuning', patterns: [/\bperformance\s+tuning\b/i, /\bquery\s+optimization\b/i] },
  { label: 'ETL', patterns: [/\betl\b/i, /\bdata\s+pipeline/i] },
  { label: 'Data Warehousing', patterns: [/\bdata\s+warehous(?:e|ing)\b/i] },
  { label: 'NoSQL', patterns: [/\bnosql\b/i] },
  { label: 'TypeScript', patterns: [/\btypescript\b/i] },
  { label: 'JavaScript', patterns: [/\bjavascript\b/i, /\bes6\b/i] },
  { label: 'React', patterns: [/\breact(?:\.js|js)?\b/i] },
  { label: 'Next.js', patterns: [/\bnext(?:\.js|js)\b/i] },
  { label: 'Node.js', patterns: [/\bnode(?:\.js|js)?\b/i] },
  { label: 'Python', patterns: [/\bpython\b/i] },
  { label: 'Java', patterns: [/\bjava\b/i] },
  { label: 'Spring Boot', patterns: [/\bspring\s*boot\b/i] },
  { label: 'Go', patterns: [/\bgolang\b/i] },
  { label: 'C#', patterns: [/\bc#\b/i, /\b\.net\b/i] },
  { label: 'Rust', patterns: [/\brust\b/i] },
  { label: 'GraphQL', patterns: [/\bgraphql\b/i] },
  { label: 'REST APIs', patterns: [/\brest(?:ful)?\s*api/i] },
  { label: 'Microservices', patterns: [/\bmicroservices?\b/i] },
  { label: 'Distributed Systems', patterns: [/\bdistributed\s+systems?\b/i] },
  { label: 'AWS', patterns: [/\baws\b/i, /\bamazon\s+web\s+services\b/i] },
  { label: 'GCP', patterns: [/\bgcp\b/i, /\bgoogle\s+cloud\b/i] },
  { label: 'Azure', patterns: [/\bazure\b/i] },
  { label: 'Docker', patterns: [/\bdocker\b/i] },
  { label: 'Kubernetes', patterns: [/\bkubernetes\b/i, /\bk8s\b/i] },
  { label: 'Terraform', patterns: [/\bterraform\b/i] },
  { label: 'CI/CD', patterns: [/\bci\/cd\b/i, /\bjenkins\b/i, /\bgithub\s+actions\b/i] },
  { label: 'Kafka', patterns: [/\bkafka\b/i] },
  { label: 'Spark', patterns: [/\bapache\s+spark\b/i, /\bpyspark\b/i] },
  { label: 'Linux', patterns: [/\blinux\b/i] },
  { label: 'Git', patterns: [/\bgit\b/i] },
  { label: 'Selenium', patterns: [/\bselenium\b/i] },
  { label: 'Playwright', patterns: [/\bplaywright\b/i] },
  { label: 'Cypress', patterns: [/\bcypress\b/i] },
  { label: 'QA Automation', patterns: [/\bqa\s+automation\b/i, /\btest\s+automation\b/i] },
  { label: 'SAP BASIS', patterns: [/\bsap\s+basis\b/i] },
  { label: 'SAP PPQM', patterns: [/\bsap\s+ppqm\b/i, /\bppqm\b/i] },
  { label: 'SAP HANA', patterns: [/\bsap\s+hana\b/i, /\bs\/4hana\b/i] },
  { label: 'Machine Learning', patterns: [/\bmachine\s+learning\b/i, /\bdeep\s+learning\b/i] },
  { label: 'System Design', patterns: [/\bsystem\s+design\b/i, /\bsolution\s+architect/i] },
];

const KNOWN_LOCATIONS: Array<{ match: RegExp; formatted: string }> = [
  { match: /\b(?:bengaluru|bangalore)\b/i, formatted: 'Bengaluru, India' },
  { match: /\bhyderabad\b/i, formatted: 'Hyderabad, India' },
  { match: /\bmumbai\b/i, formatted: 'Mumbai, India' },
  { match: /\bpune\b/i, formatted: 'Pune, India' },
  { match: /\bchennai\b/i, formatted: 'Chennai, India' },
  { match: /\b(?:gurgaon|gurugram)\b/i, formatted: 'Gurugram, India' },
  { match: /\bnoida\b/i, formatted: 'Noida, India' },
  { match: /\b(?:new\s+delhi|delhi\s*ncr|delhi)\b/i, formatted: 'Delhi NCR, India' },
  { match: /\bkolkata\b/i, formatted: 'Kolkata, India' },
  { match: /\bahmedabad\b/i, formatted: 'Ahmedabad, India' },
  { match: /\bremote\b/i, formatted: 'Remote, India' },
];

const ROLE_KEYWORDS =
  /\b(engineer|developer|architect|rearchitect|designer|manager|consultant|lead|director|analyst|specialist|scientist|administrator|dba|devops|sre|qa|tester|full\s*stack|frontend|backend|database)\b/i;

function toTitleCase(input: string): string {
  return input
    .trim()
    .replace(/\s+/g, ' ')
    .split(' ')
    .map((word) => {
      if (!word) return '';
      if (word.length <= 3 && word === word.toUpperCase() && /[A-Z]/.test(word)) {
        return word;
      }
      return word.charAt(0).toUpperCase() + word.slice(1).toLowerCase();
    })
    .join(' ');
}

/**
 * Extracts candidate name and role title from common resume filename conventions:
 * e.g. "shivam Kumar- Senior Database Designer Rearchitect.pdf"
 *   -> { name: "Shivam Kumar", title: "Senior Database Designer Rearchitect" }
 */
export function parseHintsFromFileName(fileName: string): {
  name: string;
  title: string;
} {
  const withoutExt = fileName
    .trim()
    .replace(/(?:\.(?:pdf|docx?))+$/i, '')
    .replace(/_/g, ' ')
    .replace(/([\p{Ll}])([\p{Lu}])/gu, '$1 $2')
    .trim();
  const cleaned = withoutExt
    .replace(/\b(resume|cv|curriculum\s+vitae|updated|profile|final|v\d+)\b/gi, ' ')
    .replace(/\(\d+\)/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  // Split on hyphen / en-dash / pipe
  const dashParts = cleaned
    .split(/\s*[-–|]\s*/)
    .map((p) => p.trim())
    .filter(Boolean);

  if (dashParts.length >= 2) {
    const first = dashParts[0].replace(/_/g, ' ').trim();
    const rest = dashParts.slice(1).join(' - ').replace(/_/g, ' ').trim();

    if (ROLE_KEYWORDS.test(rest) && !ROLE_KEYWORDS.test(first)) {
      return {
        name: toTitleCase(first),
        title: toTitleCase(rest),
      };
    }
    if (ROLE_KEYWORDS.test(first) && !ROLE_KEYWORDS.test(rest)) {
      return {
        name: toTitleCase(rest),
        title: toTitleCase(first),
      };
    }
    return {
      name: toTitleCase(first),
      title: toTitleCase(rest),
    };
  }

  return {
    name: toTitleCase(cleaned.replace(/[_-]/g, ' ')),
    title: '',
  };
}

const SKILLS_HEADING = /^(?:(?:core|key|technical|professional|relevant|computer)\s+)?(?:skills(?:\s+(?:summary|highlights))?|competenc(?:y|ies)|tech(?:nology|nical)? stack|technologies(?: used)?)\s*(?:(?::|[–—-])\s*(.*))?$/i;
const SECTION_END = /^(?:(?:professional|work|career)\s+)?(?:experience|employment(?: history)?|education|projects?(?: undertaken)?|certifications?|training|summary|profile|objective|languages spoken|achievements|publications|references|interests)(?:\s*[:–—-].*)?$/i;
const SKILL_CATEGORY = /^(?:programming languages|languages|frameworks|libraries|tools(?: and platforms)?|platforms|databases|cloud(?: platforms)?|operating systems|methodologies|testing|reporting|software|analytics)\s*:\s*/i;

export function mergeResumeSkills(...sources: unknown[][]): string[] {
  const skills = new Map<string, string>();
  for (const source of sources) {
    for (const value of source) {
      if (typeof value !== 'string') continue;
      const skill = value.trim().replace(/\s+/g, ' ');
      if (skill && !skills.has(skill.toLowerCase())) skills.set(skill.toLowerCase(), skill);
      if (skills.size === 60) return Array.from(skills.values());
    }
  }
  return Array.from(skills.values());
}

function extractListedSkills(lines: string[]): string[] {
  const skills: string[] = [];
  let linesRemaining = 0;
  for (const line of lines) {
    const heading = line.match(SKILLS_HEADING);
    if (heading) {
      linesRemaining = 16;
      if (!heading[1]) continue;
    } else if (!linesRemaining) {
      continue;
    } else if (SECTION_END.test(line)) {
      linesRemaining = 0;
      continue;
    }

    linesRemaining -= 1;
    const content = (heading?.[1] ?? line).replace(SKILL_CATEGORY, '');
    const entries = content.split(/[,;|•●▪·]/);
    for (const entry of entries) {
      const skill = entry.replace(/^\s*[-–—*]+\s*/, '').trim().replace(/[.;]$/, '');
      if (skill && skill.length <= 65 && skill.split(/\s+/).length <= 7 &&
        /^[\p{L}\p{N}.][\p{L}\p{N} .+#/&()_-]*$/u.test(skill) &&
        /\p{L}/u.test(skill)) {
        skills.push(skill);
      }
    }
  }
  return skills;
}

function inferSkillsFromTitleAndText(title: string, text: string, lines: string[]): string[] {
  const combined = `${title}\n${text}`;
  const inferred = CANONICAL_SKILLS.filter(item => item.patterns.some(pattern => pattern.test(combined)))
    .map(item => item.label);
  return mergeResumeSkills(extractListedSkills(lines), inferred);
}

function inferExperienceYears(text: string): number | null {
  const expPatterns = [
    /(\d{1,2}(?:\.\d)?)\s*\+?\s*(?:years?|yrs?)\s+(?:of\s+)?(?:overall\s+|total\s+|professional\s+|it\s+)?experience/i,
    /experience\s*[:\-]?\s*(\d{1,2}(?:\.\d)?)\s*\+?\s*(?:years?|yrs?)/i,
  ];
  for (const rx of expPatterns) {
    const m = text.match(rx);
    if (m && m[1]) {
      const val = Number(m[1]);
      if (!Number.isNaN(val) && val >= 0 && val <= 45) {
        return val;
      }
    }
  }

  return null;
}

const RESUME_HEADING = /^(?:(?:professional|career|work|technical)\s+)?(?:resume|cv|curriculum vitae|summary|profile|objective|experience|education|skills|contact(?: details| information)?|about me)\s*[:.]?$/i;
const NAME_LINE = /^[\p{L}][\p{L}.'’–-]*(?:\s+[\p{L}][\p{L}.'’–-]*){0,4}$/u;

function isNameLine(line: string): boolean {
  return line.length >= 2 && line.length <= 60 && NAME_LINE.test(line) &&
    !RESUME_HEADING.test(line) && !ROLE_KEYWORDS.test(line) &&
    !KNOWN_LOCATIONS.some((location) => location.match.test(line));
}

export function extractStructuredFieldsFromText(
  rawText: string,
  fileName: string
): ParsedCandidateResume {
  const fileHints = parseHintsFromFileName(fileName);
  const lines = rawText.replace(/\0/g, '').split(/\r?\n/)
    .map((line) => line.replace(/[^\S\r\n]+/g, ' ').trim())
    .filter(Boolean);
  const text = lines.join(' ');
  const header = lines.slice(0, 8);
  const headerName = header.find((line) => /^name\s*:/i.test(line))?.replace(/^name\s*:\s*/i, '');
  const candidateName = headerName || header.slice(0, 4).find(isNameLine);

  // 1. Email
  const emailMatch = text.match(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/);
  const email = emailMatch ? emailMatch[0].toLowerCase() : '';

  // Keep phone matching within a line so dates on adjacent lines cannot form a number.
  const phone = lines.flatMap((line) => Array.from(line.matchAll(
    /(?:^|[^\p{L}\d])((?:\+?\d|\()[- ().\d]{8,23}\d)(?![\p{L}\d])/gu,
  ), ([, number]) => number.trim())).find((candidate) => {
    const length = candidate.replace(/\D/g, '').length;
    return length >= 10 && length <= 15 && !/\b(?:19|20)\d{2}\s*[-–]\s*(?:19|20)\d{2}\b/.test(candidate);
  }) ?? '';

  // 3. LinkedIn URL
  const linkedinMatch = text.match(
    /https?:\/\/(?:www\.)?linkedin\.com\/in\/[a-zA-Z0-9_-]+\/?/i
  ) || text.match(/linkedin\.com\/in\/[a-zA-Z0-9_-]+/i);
  const linkedin_url = linkedinMatch
    ? linkedinMatch[0].startsWith('http')
      ? linkedinMatch[0]
      : `https://${linkedinMatch[0]}`
    : '';

  const locationLine = header.find((line) => /^(?:current )?(?:location|based in)\s*:/i.test(line));
  const location = locationLine?.replace(/^[^:]+:\s*/, '') ||
    KNOWN_LOCATIONS.find((entry) => header.some((line) => entry.match.test(line)))?.formatted || '';

  const headerTitle = header.find((line) =>
    line !== candidateName && line.length <= 80 && ROLE_KEYWORDS.test(line) &&
    !line.includes('@') && !/https?:|\d{1,2}\s*\+?\s*(?:years|yrs)/i.test(line)
  );
  const full_name = candidateName && isNameLine(candidateName)
    ? candidateName
    : isNameLine(fileHints.name) ? fileHints.name : '';
  const current_title = headerTitle || (ROLE_KEYWORDS.test(fileHints.title) ? fileHints.title : '');
  const total_experience_years = inferExperienceYears(text);
  const skills = inferSkillsFromTitleAndText(headerTitle || '', text, lines);
  const summaryIndex = lines.findIndex((line) => /^(?:(?:professional|career)\s+)?summary\s*:?$/i.test(line));
  const summaryLine = summaryIndex < 0 ? '' : lines[summaryIndex + 1] || '';
  const summary = RESUME_HEADING.test(summaryLine) ? '' : summaryLine;

  return {
    full_name,
    current_title,
    email,
    phone,
    linkedin_url,
    location,
    total_experience_years,
    skills,
    summary,
    parseSource: text ? 'document_text' : 'filename_and_heuristics',
  };
}

async function arrayBufferToBase64(buffer: ArrayBuffer): Promise<string> {
  const bytes = new Uint8Array(buffer);
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const sub = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode(...sub);
  }
  return btoa(binary);
}

/** Prefer server extraction and use local document text when the server cannot read the file. */
export async function parseResumeFile(file: File, signal?: AbortSignal): Promise<ParsedCandidateResume> {
  const buffer = await file.arrayBuffer();
  signal?.throwIfAborted();

  // Base64 expands the request body. Keep the upload below Vercel's request limit.
  if (file.size <= 3 * 1024 * 1024) {
    try {
      const session = typeof window === 'undefined'
        ? null
        : (await (await import('./supabase')).supabase.auth.getSession()).data.session;
      signal?.throwIfAborted();
      const timeout = AbortSignal.timeout(15_000);
      const res = await fetch('/api/resumes/parse', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(session ? { Authorization: `Bearer ${session.access_token}` } : {}),
        },
        body: JSON.stringify({
          fileName: file.name,
          mimeType: file.type || 'application/octet-stream',
          base64Data: await arrayBufferToBase64(buffer),
        }),
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      });
      if (res.ok) {
        const { parsed } = (await res.json()) as { parsed?: ParsedCandidateResume };
        if (parsed && parsed.parseSource !== 'filename_and_heuristics') return parsed;
      }
    } catch {
      signal?.throwIfAborted();
    }
  }

  let text = '';
  try {
    const { readResumeText } = await import('./resumeText');
    text = await readResumeText(new Uint8Array(buffer));
  } catch {
    // A missing parser chunk or an unreadable document still permits manual entry.
  }
  signal?.throwIfAborted();
  return extractStructuredFieldsFromText(text, file.name);
}
