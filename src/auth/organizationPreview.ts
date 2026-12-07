export const ORGANIZATION_PREVIEW_KEY = 'hirenest_impersonated_org';

export function getVendorPreviewOrgId(): string | null {
  if (typeof window === 'undefined') return null;
  try {
    const preview = JSON.parse(window.sessionStorage.getItem(ORGANIZATION_PREVIEW_KEY) || 'null');
    return preview?.type === 'vendor' && typeof preview.id === 'string' ? preview.id : null;
  } catch {
    return null;
  }
}
