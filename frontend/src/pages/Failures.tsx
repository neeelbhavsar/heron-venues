import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { Empty, PageHead, Spinner, useToast } from '../components/ui';
import { api, ApiError } from '../lib/api';
import { useMe } from '../lib/auth';
import { bytes, fmtDateTime } from '../lib/format';

interface Failure {
  id: number;
  status: string;
  event_name: string | null;
  processing_error: string | null;
  created_at: string;
  updated_at: string;
  filename: string | null;
  size_bytes: number | null;
  uploaded_by_name: string | null;
  uploaded_by_key_name: string | null;
}

export function FailuresPage() {
  const { user } = useMe();
  const qc = useQueryClient();
  const toast = useToast();
  const q = useQuery({ queryKey: ['bookings', 'failures'], queryFn: () => api.get<{ failures: Failure[] }>('/admin/processing-failures').then((r) => r.failures) });
  async function retry(id: number) {
    try {
      await api.post(`/bookings/${id}/read-again`);
      toast(`Reading booking #${id} again.`);
      qc.invalidateQueries({ queryKey: ['bookings'] });
    } catch (e) {
      toast(e instanceof ApiError ? e.message : 'Could not retry.', 'error');
    }
  }
  return (
    <div className="page">
      <PageHead title="Processing failures">
        Request PDFs that could not be read (for example scanned images with no text, or damaged files). The booking still exists; fill its values in by hand or try again.
      </PageHead>
      <section className="panel">
        {q.isLoading ? (
          <div className="empty"><Spinner /></div>
        ) : !q.data?.length ? (
          <Empty title="Nothing has failed">Every uploaded request was read.</Empty>
        ) : (
          <table className="ledger">
            <thead><tr><th>Booking</th><th>File</th><th>Error</th><th>Uploaded</th><th /></tr></thead>
            <tbody>
              {q.data.map((f) => (
                <tr key={f.id}>
                  <td><Link to={`/bookings/${f.id}`}>#{f.id}</Link> <span className="muted small">{f.status}</span></td>
                  <td>{f.filename}<div className="small muted">{f.size_bytes ? bytes(f.size_bytes) : ''}</div></td>
                  <td className="small" style={{ maxWidth: 360 }}>{f.processing_error}</td>
                  <td className="small">{fmtDateTime(f.created_at, user.timezone)}<div className="muted">{f.uploaded_by_name ?? f.uploaded_by_key_name ?? ''}</div></td>
                  <td className="r">{f.status === 'requested' && <button className="btn sm" onClick={() => retry(f.id)}>Read again</button>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>
    </div>
  );
}
