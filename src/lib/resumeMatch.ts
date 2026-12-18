import type { Candidate } from '../types/db';

export interface ResumeMatchDocument {
  version_number: number;
  sha256: string;
  storage_path: string;
  parsed_claims?: Record<string, unknown> | null;
}

export function hasResumeExtraction(parsed?: Record<string, unknown> | null): parsed is Record<string, unknown> {
  return (parsed?.parseSource === 'document_text' || parsed?.parseSource === 'ai_and_document') &&
    Array.isArray(parsed.skills);
}

export function createResumeMatchInput(
  document: ResumeMatchDocument,
  parsed: Record<string, unknown>,
  text: string,
) {
  const skills = Array.isArray(parsed.skills) ? parsed.skills.filter((skill): skill is string => typeof skill === 'string') : [];
  return {
    version: document.version_number,
    hash: document.sha256,
    path: document.storage_path,
    title: typeof parsed.current_title === 'string' ? parsed.current_title : '',
    summary: typeof parsed.summary === 'string' ? parsed.summary : '',
    skills,
    text,
    location: typeof parsed.location === 'string' ? parsed.location : null,
    years: typeof parsed.total_experience_years === 'number' ? parsed.total_experience_years : null,
  };
}

export type ResumeMatchInput = ReturnType<typeof createResumeMatchInput> & {
  usesSavedExtractionOnly?: boolean;
};

export async function withSavedResumeExtraction(
  document: ResumeMatchDocument,
  readResume: () => Promise<ResumeMatchInput>,
): Promise<ResumeMatchInput> {
  try {
    return await readResume();
  } catch (error) {
    if (!hasResumeExtraction(document.parsed_claims)) throw error;
    return {
      ...createResumeMatchInput(document, document.parsed_claims, ''),
      usesSavedExtractionOnly: true,
    };
  }
}

export function candidateForResumeMatch(candidate: Candidate, resume: ResumeMatchInput): Candidate {
  return {
    ...candidate,
    current_title: resume.title,
    summary: resume.summary,
    skills: resume.skills,
    parsed_data: resume.text ? { resume_text: resume.text } : null,
    resume_path: resume.path,
    resume_hash: resume.hash,
    location: resume.location,
    total_experience_years: resume.years,
  };
}
