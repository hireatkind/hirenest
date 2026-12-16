import { useEffect, useState } from 'react';
import { usePersistedState } from './usePersistedState';

export function useRequirementSearch(storageKey: string, urlSearch: string | null, setPage: (page: number) => void) {
  const [search, setSearch] = usePersistedState(storageKey, '', urlSearch);
  const [query, setQuery] = useState(() => search.trim());
  const [lastUrlSearch, setLastUrlSearch] = useState(urlSearch);

  // The global search can navigate to another search on an already-mounted page.
  if (urlSearch !== lastUrlSearch) {
    setLastUrlSearch(urlSearch);
    if (urlSearch !== null) {
      setSearch(urlSearch);
      setQuery(urlSearch.trim());
      setPage(1);
    }
  }

  useEffect(() => {
    if (search.trim() === query) return;
    const timer = window.setTimeout(() => {
      setQuery(search.trim());
      setPage(1);
    }, 250);
    return () => window.clearTimeout(timer);
  }, [search, query, setPage]);

  return { search, setSearch, query };
}
