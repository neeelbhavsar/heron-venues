import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { api } from '../lib/api';
import { fmtDateTime, STATUS_LABEL } from '../lib/format';
import type { Status } from '../lib/types';
import { Empty, PageHead, Spinner } from '../components/ui';

interface ExportRow {
  id: number;
  filters: Record<string, unknown> | string;
  status: 'queued' | 'running' | 'done' | 'failed';
  row_count: number | null;
  error: string | null;
  created_at: string;
  finished_at: string | null;
}

function describe(f: Record<string, unknown>): string {
  const parts: string[] = [];
  if (typeof f.status === 'string' && f.status) f.status = f.status.split(',');
  if (Array.isArray(f.status) && f.status.length) parts.push((f.status as Status[]).map((s) => STATUS_LABEL[s]).join(', '));
  if (f.from || f.to) parts.push(`events ${f.from ?? '…'} to ${f.to ?? '…'}`);
  if (f.q) parts.push(`“${f.q}”`);
  if (f.venue) parts.push('one venue');
  if (f.room) parts.push('one room');
  if (f.approver) parts.push('one approver');
  if (f.event_type) parts.push(String(f.event_type).replace('_', ' '));
  if (f.waiting_for_me) parts.push('waiting for me');
  return parts.length ? parts.join(' · ') : 'All bookings you can see';
}

export function ExportsPage() {
  const q = useQuery({
    queryKey: ['exports'],
    queryFn: () => api.get<{ exports: ExportRow[] }>('/reports/exports').then((r) => r.exports),
    refetchInterval: (query) => (query.state.data?.some((e) => e.status === 'queued' || e.status === 'running') ? 3000 : false),
  });
  return (
    <div className="page">
      <PageHead title="Exports">
        CSV exports of filtered booking lists. Large exports run in the background; start one from the <Link to="/bookings">booking list</Link> and download it here when it's ready.
      </PageHead>
      <section className="panel">
        {q.isLoading ? (
          <div className="empty"><Spinner /></div>
        ) : !q.data?.length ? (
          <Empty title="No exports yet">Filter the booking list, then choose Export CSV.</Empty>
        ) : (
          <table className="ledger">
            <thead>
              <tr><th>Requested</th><th>Filters</th><th>Status</th><th className="r">Rows</th><th /></tr>
            </thead>
            <tbody>
              {q.data.map((e) => (
                <tr key={e.id}>
                  <td className="num">{fmtDateTime(e.created_at)}</td>
                  <td className="ink-2">{describe(typeof e.filters === 'string' ? JSON.parse(e.filters) : e.filters)}</td>
                  <td>
                    {e.status === 'done' ? <span className="tag green">Ready</span> : e.status === 'failed' ? <span className="tag brick" title={e.error ?? ''}>Failed</span> : <span className="processing"><Spinner /> {e.status === 'queued' ? 'Queued' : 'Building'}</span>}
                  </td>
                  <td className="r num">{e.row_count?.toLocaleString() ?? '-'}</td>
                  <td className="r">{e.status === 'done' && <a className="btn sm" href={`/api/reports/exports/${e.id}/download`}>Download</a>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>
    </div>
  );
}
