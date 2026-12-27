import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { fetchHiringOverview, hiringOverviewCards, type OverviewWorkspace } from '../../api/hiringOverview';
import { Dialog } from '../ui/kit';

export function HiringOverview({ workspace, orgId, userId }: {
  workspace: OverviewWorkspace; orgId: string; userId: string;
}) {
  const [selection, setSelection] = useState('');
  const [page, setPage] = useState(0);
  const query = useQuery({
    queryKey: ['hiring-overview', workspace, orgId, userId],
    queryFn: () => fetchHiringOverview(workspace, orgId),
    refetchInterval: 60_000,
  });
  const cards = query.data ? hiringOverviewCards(query.data, workspace, orgId, Date.now()) : [];
  const selected = cards.find(card => card.label === selection);
  const standalone = selection === 'Open requirements' || selection === 'Candidates added';
  const lastPage = Math.max(0, Math.ceil((selected?.rows.length ?? 0) / 25) - 1);
  const currentPage = Math.min(page, lastPage);
  return (
    <section className="space-y-3">
      <h2 className="text-base font-bold">{workspace === 'vendor' ? 'Vendor candidate overview' : 'Client hiring overview'}</h2>
      {query.isPending && <p role="status">Loading hiring activity…</p>}
      {query.isError && <p role="alert">Hiring activity could not be loaded. <button className="underline" onClick={() => query.refetch()}>Retry</button></p>}
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        {cards.map(card => <button key={card.label} type="button"
          className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4 text-left shadow-sm hover:border-[var(--accent)]"
          onClick={() => { setSelection(card.label); setPage(0); }}>
          <span className="block text-2xl font-bold tabular-nums">{card.rows.length}</span>
          <span className="text-sm">{card.label}</span>
        </button>)}
      </div>
      <Dialog open={Boolean(selected)} onClose={() => setSelection('')} title={selection} maxWidth="max-w-5xl">
        {selected && (selected.rows.length === 0 ? <p>No records for this status.</p> :
          <>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead><tr className="border-b">
                  <th className="p-2">{selection === 'Open requirements' ? 'Requirement' : 'Candidate'}</th>
                  {selection !== 'Open requirements' && <th className="p-2">{standalone ? 'Current title' : 'Requirement'}</th>}
                  <th className="p-2">Status</th>
                  {!standalone && <><th className="p-2">Status notes</th><th className="p-2">Feedback</th></>}
                </tr></thead>
                <tbody>{selected.rows.slice(currentPage * 25, (currentPage + 1) * 25).map(row => (
                  <tr key={row.id} className="border-b align-top">
                    <td className="p-2"><Link to={row.href} className="font-semibold underline">{row.name}</Link></td>
                    {selection !== 'Open requirements' && <td className="p-2">{row.requirement}</td>}
                    <td className="p-2">{row.status}</td>
                    {!standalone && [row.notes, row.feedback].map((items, i) =>
                      <td key={i} className="min-w-40 whitespace-pre-wrap break-words p-2">{items.length
                        ? items.map((item, j) => <p key={j} className="mb-1">{item}</p>) : '—'}</td>)}
                  </tr>
                ))}</tbody>
              </table>
            </div>
            {lastPage > 0 && <div className="mt-4 flex items-center gap-3 text-sm">
              <button disabled={!currentPage} onClick={() => setPage(currentPage - 1)}>Previous</button>
              <span>Page {currentPage + 1} of {lastPage + 1}</span>
              <button disabled={currentPage >= lastPage} onClick={() => setPage(currentPage + 1)}>Next</button>
            </div>}
          </>
        )}
      </Dialog>
    </section>
  );
}
