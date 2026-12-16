import type { Profile, Requirement } from '../types/db';

const storageKey = 'hn:requirement-lists:v1';
const maxSnapshots = 4;
const batchSize = 80;

type RequirementVersion = Pick<Requirement, 'id' | 'updated_at' | 'organizations'>;
type Snapshots = [string, Requirement[]][];

let snapshots: Snapshots | undefined;
let cacheGeneration = 0;

export const requirementListRefresh = {
  staleTime: 60_000,
  refetchInterval: 60_000,
  refetchOnWindowFocus: true,
  refetchIntervalInBackground: false,
} as const;

export function requirementListScope(profile: Profile | null, isImpersonating = false) {
  return profile && JSON.stringify([profile.id, profile.role, profile.org_id, isImpersonating]);
}

function readSnapshots(): Snapshots {
  if (snapshots) return snapshots;
  try {
    const stored = JSON.parse(sessionStorage.getItem(storageKey) || '[]');
    if (Array.isArray(stored)) {
      return (snapshots = stored.filter((entry) => Array.isArray(entry) &&
        typeof entry[0] === 'string' && Array.isArray(entry[1])).slice(0, maxSnapshots));
    }
  } catch {
    // Storage can be unavailable or cleared by the browser.
  }
  return (snapshots = []);
}

export function clearRequirementListCache() {
  cacheGeneration += 1;
  snapshots = [];
  try {
    sessionStorage.removeItem(storageKey);
  } catch {
    // The in-memory cache has already been cleared.
  }
}

export async function refreshRequirementRows(
  key: string,
  loadRows: (ids?: string[]) => Promise<Requirement[]>,
  loadVersions: () => Promise<RequirementVersion[]>,
  unfilteredKey?: string,
): Promise<Requirement[]> {
  const stored = readSnapshots();
  const exact = stored.find(([scope]) => scope === key)?.[1];
  // Reuse details from the same authorised list after the search verifies IDs and versions.
  const cached = exact ?? (unfilteredKey ? stored.find(([scope]) => scope === unfilteredKey)?.[1] : undefined);
  const generation = cacheGeneration;
  let rows: Requirement[];
  if (!cached) {
    rows = await loadRows();
  } else {
    // Recheck access before reusing any cached details, including on a page reload.
    const versions = await loadVersions();
    const byId = new Map(cached.map((row) => [row.id, row]));
    const changedIds = versions.filter((version) => {
      const previous = byId.get(version.id);
      return !previous || previous.updated_at !== version.updated_at ||
        previous.organizations?.id !== version.organizations?.id ||
        previous.organizations?.name !== version.organizations?.name;
    }).map(({ id }) => id);

    if (!changedIds.length && versions.length === cached.length &&
      versions.every(({ id }, index) => id === cached[index].id)) {
      return cached;
    }

    for (let i = 0; i < changedIds.length; i += batchSize) {
      const ids = changedIds.slice(i, i + batchSize);
      for (const id of ids) byId.delete(id);
      for (const row of await loadRows(ids)) byId.set(row.id, row);
    }
    rows = versions.flatMap(({ id }) => {
      const row = byId.get(id);
      return row ? [row] : [];
    });
  }

  if (generation === cacheGeneration && (!unfilteredKey || !cached || exact)) {
    const updated: Snapshots = [[key, rows], ...readSnapshots().filter(([scope]) => scope !== key)];
    snapshots = updated.slice(0, maxSnapshots);
    try {
      sessionStorage.setItem(storageKey, JSON.stringify(snapshots));
    } catch {
      // Keep refreshes incremental until the tab reloads.
    }
  }
  return rows;
}
