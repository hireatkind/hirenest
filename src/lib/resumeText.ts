const MAX_RESUME_TEXT = 40_000;
const XML_ENTITIES: Record<string, string> = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'",
};

export async function readResumeText(bytes: Uint8Array): Promise<string> {
  if (new TextDecoder().decode(bytes.subarray(0, 5)) === '%PDF-') {
    const { getDocumentProxy, extractText } = await import('unpdf');
    const document = await getDocumentProxy(bytes.slice());
    try {
      const pages = Array.from({ length: Math.min(document.numPages, 20) }, (_, index) => index + 1);
      const { text } = await extractText(document, { pages, mergePages: true });
      return text.slice(0, MAX_RESUME_TEXT);
    } finally {
      await document.loadingTask.destroy();
    }
  }

  if (bytes[0] !== 0x50 || bytes[1] !== 0x4b) return '';
  const { unzipSync, strFromU8 } = await import('fflate');
  const entries = unzipSync(bytes, {
    filter: (entry) => entry.name === 'word/document.xml' && entry.originalSize <= 4 * 1024 * 1024,
  });
  const document = entries['word/document.xml'];
  if (!document) return '';
  return strFromU8(document)
    .replace(/<\/w:p\s*>|<w:(?:br|cr)\b[^>]*>/g, '\n')
    .replace(/<w:tab\b[^>]*>/g, ' ')
    .replace(/<[^>]*>/g, '')
    .replace(/&(amp|lt|gt|quot|apos|#\d+|#x[\da-f]+);/gi, (entity, code: string) => {
      if (!code.startsWith('#')) return XML_ENTITIES[code] ?? entity;
      const point = code[1].toLowerCase() === 'x'
        ? Number.parseInt(code.slice(2), 16)
        : Number.parseInt(code.slice(1), 10);
      return point <= 0x10ffff ? String.fromCodePoint(point) : entity;
    })
    .slice(0, MAX_RESUME_TEXT);
}
