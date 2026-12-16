import assert from 'node:assert/strict';
import { test } from 'node:test';
import { build } from 'esbuild';
import { mkdir, unlink } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import path from 'node:path';
import { strToU8, zipSync } from 'fflate';

const output = path.resolve('node_modules/.cache/resume-parsing-test.mjs');
await mkdir(path.dirname(output), { recursive: true });
await build({
  stdin: {
    contents: "export * from './src/lib/resumeParser'; export * from './src/lib/resumeText';",
    resolveDir: process.cwd(),
    loader: 'ts',
  },
  outfile: output,
  bundle: true,
  platform: 'node',
  format: 'esm',
  packages: 'external',
});
const { extractStructuredFieldsFromText, parseHintsFromFileName, parseResumeFile, readResumeText } = await import(pathToFileURL(output));
await unlink(output);

test('repeated document extensions are removed from the candidate name suggestion', () => {
  assert.deepEqual(parseHintsFromFileName('SyedAbidHussain _Resume.pdf.pdf'), {
    name: 'Syed Abid Hussain',
    title: '',
  });
});

test('a server parsing timeout falls back to the document in the browser', async (t) => {
  t.mock.method(AbortSignal, 'timeout', () => {
    const controller = new AbortController();
    queueMicrotask(() => controller.abort());
    return controller.signal;
  });
  let requestAborted = false;
  t.mock.method(globalThis, 'fetch', async (_url, { signal }) => {
    await Promise.resolve();
    requestAborted = signal.aborted;
    signal.throwIfAborted();
    return new Response(null, { status: 503 });
  });
  const zip = zipSync({
    'word/document.xml': strToU8('<w:document><w:body><w:p><w:t>Priya Shah</w:t></w:p></w:body></w:document>'),
  });
  const parsed = await parseResumeFile(new File([zip], 'resume.docx'), new AbortController().signal);
  assert.equal(requestAborted, true);
  assert.equal(parsed.full_name, 'Priya Shah');
  assert.equal(parsed.parseSource, 'document_text');
});

test('extracts DOCX paragraphs and joins text split across Word formatting runs', async () => {
  const xml = `<w:document><w:body>
    <w:p><w:r><w:t>Priya </w:t></w:r><w:r><w:t>Shah</w:t></w:r></w:p>
    <w:p><w:r><w:t>Data Engineer</w:t></w:r></w:p>
    <w:p><w:r><w:t>Location: Ahmedabad, India</w:t></w:r></w:p>
    <w:p><w:r><w:t>5 years of total experience using Python &amp; SQL.</w:t></w:r></w:p>
    <w:p><w:r><w:t>priya&#64;example.com</w:t></w:r></w:p>
  </w:body></w:document>`;
  const zip = zipSync({ 'word/document.xml': strToU8(xml) });
  const text = await readResumeText(zip);
  const parsed = extractStructuredFieldsFromText(text, 'Resume final.docx');
  assert.equal(parsed.full_name, 'Priya Shah');
  assert.equal(parsed.current_title, 'Data Engineer');
  assert.equal(parsed.location, 'Ahmedabad, India');
  assert.equal(parsed.email, 'priya@example.com');
  assert.equal(parsed.total_experience_years, 5);
  assert.deepEqual(parsed.skills, ['SQL', 'Python']);
  assert.equal(parsed.phone, '');
  assert.equal(parsed.summary, '');
});

test('extracts actual PDF text rather than interpreting raw container bytes', async () => {
  const stream = 'BT /F1 16 Tf 30 120 Td (Maya Rao) Tj 0 -20 Td (QA Engineer) Tj ET';
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 150] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
  ];
  let pdf = '%PDF-1.4\n';
  const offsets = objects.map((object, index) => {
    const offset = pdf.length;
    pdf += `${index + 1} 0 obj\n${object}\nendobj\n`;
    return offset;
  });
  const xref = pdf.length;
  pdf += `xref\n0 6\n0000000000 65535 f \n${offsets.map((offset) => `${String(offset).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  const parsed = extractStructuredFieldsFromText(await readResumeText(strToU8(pdf)), 'resume.pdf');
  assert.equal(parsed.full_name, 'Maya Rao');
  assert.equal(parsed.current_title, 'QA Engineer');
  assert.equal(parsed.location, '');
  assert.equal(parsed.total_experience_years, null);
  assert.deepEqual(parsed.skills, []);
});

test('a successful parse keeps missing fields blank', async (t) => {
  const parsed = extractStructuredFieldsFromText('Neha Sen\nSoftware Engineer', 'Other Name.pdf');
  t.mock.method(globalThis, 'fetch', async () => Response.json({ parsed }));
  const result = await parseResumeFile(new File(['email@example.com Hyderabad 8 years of experience'], 'Other Name.pdf'));
  assert.equal(result.full_name, 'Neha Sen');
  assert.equal(result.current_title, 'Software Engineer');
  assert.equal(result.email, '');
  assert.equal(result.location, '');
  assert.equal(result.total_experience_years, null);
  assert.deepEqual(result.skills, []);
});

test('unreadable CVs report missing data and cancelled uploads stop', async (t) => {
  t.mock.method(globalThis, 'fetch', async () => new Response(null, { status: 503 }));
  const file = new File(['unreadable binary'], 'resume.pdf');
  const result = await parseResumeFile(file);
  assert.equal(result.parseSource, 'filename_and_heuristics');
  assert.equal(result.full_name, '');
  assert.equal(result.current_title, '');
  assert.equal(result.total_experience_years, null);
  assert.deepEqual(result.skills, []);
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(parseResumeFile(file, controller.signal), { name: 'AbortError' });
});

test('reads the new resume skills section, including tools outside the fallback vocabulary', () => {
  const oldResume = extractStructuredFieldsFromText(
    'Priya Shah\nData Engineer\nTechnical skills: PostgreSQL, Python', 'Old.docx',
  );
  const latest = extractStructuredFieldsFromText(
    'Priya Shah\nData Engineer\nTechnical Skills\nTools: Databricks; Azure Synapse Analytics\n• dbt • Fivetran • DBT\nWork Experience\nTeam Lead',
    'Updated.docx',
  );
  assert.ok(oldResume.skills.includes('PostgreSQL'));
  assert.deepEqual(latest.skills, ['Databricks', 'Azure Synapse Analytics', 'dbt', 'Fivetran', 'Azure']);
  assert.ok(!latest.skills.includes('PostgreSQL'));
});
