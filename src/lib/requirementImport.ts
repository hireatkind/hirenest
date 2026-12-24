import { strFromU8, unzipSync } from 'fflate';

export interface ImportedRequirementDraft {
  title: string;
  description: string;
  location?: string;
  minExperience?: string;
  maxExperience?: string;
  skills: string[];
}

export function parseRequirementImportText(input: string): ImportedRequirementDraft {
  const text = input.replace(/\r/g, '').trim();
  if (text.length < 20) throw new Error('Paste a fuller requirement description before extracting fields.');
  const lines = text.split('\n').map((line) => line.trim()).filter(Boolean);
  const stripChatHeader = (line: string) => line
    .replace(/^\[?\d{1,2}[/:.-]\d{1,2}[/:.-][^\]]*\]?\s*[^:]{0,80}:\s*/, '')
    .replace(/^[-•▪️\s]+/, '').trim();
  const cleanLines = lines.map(stripChatHeader).filter(Boolean);
  const labelledTitle = text.match(/(?:job\s*title|role|position)\s*[:\-]\s*([^\n]+)/i)?.[1]?.trim();
  const title = (labelledTitle || cleanLines.find((line) => line.length >= 4 && line.length <= 120) || 'New requirement')
    .replace(/^title\s*[:\-]\s*/i, '').slice(0, 200);

  const exp = text.match(/(\d+(?:\.\d+)?)\s*(?:-|to)\s*(\d+(?:\.\d+)?)\s*(?:years?|yrs?)(?:\s+of\s+experience)?/i)
    || text.match(/(?:minimum|min\.?|at\s+least)\s*(\d+(?:\.\d+)?)\s*(?:years?|yrs?)/i);
  const location = text.match(/(?:location|based\s+in|work\s+location)\s*[:\-]\s*([^\n;]+)/i)?.[1]?.trim();

  const skillLines: string[] = [];
  let collectingSkills = false;
  for (const raw of lines) {
    const line = stripChatHeader(raw);
    if (/^(mandatory|required|preferred|good\s+to\s+have)?\s*(technical\s+)?skills?\s*[:\-]?$/i.test(line)) {
      collectingSkills = true;
      continue;
    }
    if (collectingSkills && /^(experience|location|budget|salary|responsibilities|description|role summary)\s*[:\-]?/i.test(line)) collectingSkills = false;
    if (collectingSkills) skillLines.push(line.replace(/^[-•▪️\s]+/, '').trim());
  }
  const skills = [...new Set(skillLines.flatMap((line) => line.split(/[,;|]/).map((skill) => skill.trim()).filter((skill) => skill.length > 1 && skill.length <= 80)))].slice(0, 40);
  return {
    title,
    description: text,
    ...(location ? { location: location.replace(/[.;,]+$/, '').slice(0, 160) } : {}),
    ...(exp ? { minExperience: exp[1], ...(exp[2] ? { maxExperience: exp[2] } : { maxExperience: exp[1] }) } : {}),
    skills,
  };
}

export async function extractRequirementDocx(file: File): Promise<string> {
  if (!file.name.toLowerCase().endsWith('.docx')) throw new Error('Upload a .docx document.');
  if (file.size > 8 * 1024 * 1024) throw new Error('Requirement documents must be 8 MB or smaller.');
  const archive = unzipSync(new Uint8Array(await file.arrayBuffer()));
  const documentXml = archive['word/document.xml'];
  if (!documentXml) throw new Error('This DOCX file does not contain a readable document body.');
  const xml = new DOMParser().parseFromString(strFromU8(documentXml), 'application/xml');
  if (xml.querySelector('parsererror')) throw new Error('Could not read the DOCX document.');
  const paragraphs = Array.from(xml.getElementsByTagName('w:p')).map((paragraph) =>
    Array.from(paragraph.getElementsByTagName('w:t')).map((node) => node.textContent || '').join('')
  ).filter(Boolean);
  const text = paragraphs.join('\n').trim();
  if (text.length < 20) throw new Error('No usable requirement text was found in this document.');
  return text;
}
