/** Accept only a local public job route from an application confirmation link. */
export function publicApplicationReturnPath(value: string | null): string | null {
  const match = /^\/jobs\/([\w-]+)\/?(?:\?apply=1)?$/.exec(value || '');
  return match ? `/jobs/${match[1]}?apply=1` : null;
}

export function isApplicationTimeout(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const { status, code, message } = error as { status?: number | string; code?: string; message?: string };
  return [502, 503, 504].includes(Number(status)) || code === '57014' ||
    /\bhttp\s+50[234]\b|statement timeout|gateway timeout/i.test(message || '');
}
