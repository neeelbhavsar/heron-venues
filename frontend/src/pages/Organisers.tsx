import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { Dialog, Empty, Field, PageHead, Spinner, useDebounced, useToast } from '../components/ui';
import { api, ApiError, qs } from '../lib/api';
import { useMe, useRole } from '../lib/auth';
import { fmtDateTime } from '../lib/format';
import type { Organiser } from '../lib/types';

export function OrganisersPage() {
  const { isAdmin } = useRole();
  const { user } = useMe();
  const [search, setSearch] = useState('');
  const q = useDebounced(search);
  const list = useQuery({ queryKey: ['organisers', q], queryFn: () => api.get<{ organisers: Organiser[] }>(`/organisers${qs({ q })}`).then((r) => r.organisers) });
  const [editing, setEditing] = useState<Organiser | 'new' | null>(null);
  const [revealed, setRevealed] = useState<Record<number, string | null>>({});
  const toast = useToast();

  async function reveal(o: Organiser) {
    try {
      const r = await api.post<{ gov_id: string | null }>(`/organisers/${o.id}/gov-id/reveal`);
      setRevealed((x) => ({ ...x, [o.id]: r.gov_id }));
      setTimeout(() => setRevealed((x) => { const { [o.id]: _, ...rest } = x; return rest; }), 30_000);
    } catch (e) {
      toast(e instanceof ApiError ? e.message : 'Could not show the ID number.', 'error');
    }
  }

  return (
    <div className="page">
      <PageHead title="Organisers" actions={<button className="btn primary" onClick={() => setEditing('new')}>Add organiser</button>}>
        The people and companies who book your rooms. Government ID numbers can be entered by anyone here but only Admins can see them, and every view is recorded.
      </PageHead>
      <div className="filters row" style={{ marginBottom: 16 }}>
        <Field label="Search" className="wide">
          <input className="input" placeholder="Name, company or email" value={search} onChange={(e) => setSearch(e.target.value)} />
        </Field>
      </div>
      <section className="panel">
        {list.isLoading ? (
          <div className="empty"><Spinner /></div>
        ) : !list.data?.length ? (
          <Empty title={q ? 'No organisers match' : 'No organisers yet'} />
        ) : (
          <table className="ledger">
            <thead>
              <tr><th>Organiser</th><th>Email</th><th>ID number</th><th className="r">Bookings</th><th /></tr>
            </thead>
            <tbody>
              {list.data.map((o) => (
                <tr key={o.id}>
                  <td className="title-cell">
                    <b>{o.name}</b>
                    {o.company && <div className="sub">{o.company}</div>}
                  </td>
                  <td>{o.email ?? <span className="muted">-</span>}</td>
                  <td>
                    {!o.has_gov_id ? (
                      <span className="muted">Not on file</span>
                    ) : o.id in revealed ? (
                      <span className="secret mono">{revealed[o.id] ?? '-'}</span>
                    ) : (
                      <span className="row">
                        <span className="mono muted">••••••••</span>
                        {isAdmin && <button className="btn sm ghost" onClick={() => reveal(o)}>Show</button>}
                      </span>
                    )}
                    {o.has_gov_id && o.gov_id_updated_at && <div className="small muted">updated {fmtDateTime(o.gov_id_updated_at, user.timezone)}</div>}
                  </td>
                  <td className="r num">
                    {o.booking_count ? <Link to={`/bookings?q=${encodeURIComponent(o.email ?? o.name)}`}>{o.booking_count}</Link> : 0}
                  </td>
                  <td className="r"><button className="btn sm" onClick={() => setEditing(o)}>Edit</button></td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>
      {editing && <OrganiserDialog organiser={editing === 'new' ? null : editing} onClose={() => setEditing(null)} />}
    </div>
  );
}

function OrganiserDialog({ organiser, onClose }: { organiser: Organiser | null; onClose: () => void }) {
  const qc = useQueryClient();
  const toast = useToast();
  const [name, setName] = useState(organiser?.name ?? '');
  const [company, setCompany] = useState(organiser?.company ?? '');
  const [email, setEmail] = useState(organiser?.email ?? '');
  const [govMode, setGovMode] = useState<'keep' | 'set' | 'remove'>(organiser ? 'keep' : 'set');
  const [govId, setGovId] = useState('');
  const [error, setError] = useState<string | null>(null);

  async function save() {
    setError(null);
    const body: Record<string, unknown> = { name, company: company || null, email: email || null };
    if (govMode === 'set' && govId.trim()) body.gov_id = govId.trim();
    if (govMode === 'remove') body.gov_id = null;
    try {
      if (organiser) await api.patch(`/organisers/${organiser.id}`, { ...body, version: organiser.version });
      else await api.post('/organisers', body);
      qc.invalidateQueries({ queryKey: ['organisers'] });
      toast('Organiser saved.');
      onClose();
    } catch (e) {
      setError(e instanceof ApiError ? (e.isStale ? 'Someone else changed this organiser. Close and open it again.' : e.message) : 'Could not save.');
    }
  }

  return (
    <Dialog
      open
      onClose={onClose}
      title={organiser ? `Edit ${organiser.name}` : 'Add organiser'}
      footer={
        <>
          <button className="btn ghost" onClick={onClose}>Cancel</button>
          <button className="btn primary" disabled={!name.trim()} onClick={save}>Save</button>
        </>
      }
    >
      <div className="stack">
        <Field label="Name"><input className="input" value={name} onChange={(e) => setName(e.target.value)} autoFocus /></Field>
        <Field label="Company"><input className="input" value={company} onChange={(e) => setCompany(e.target.value)} /></Field>
        <Field label="Email" hint="Confirmation emails go here."><input className="input" type="email" value={email} onChange={(e) => setEmail(e.target.value)} /></Field>
        <fieldset className="stack-sm" style={{ border: '1px solid var(--line)', borderRadius: 'var(--r)', padding: 12 }}>
          <legend className="small">Government ID number</legend>
          {organiser && (
            <div className="row wrap small">
              <label className="check"><input type="radio" checked={govMode === 'keep'} onChange={() => setGovMode('keep')} /> {organiser.has_gov_id ? 'Keep the one on file' : 'Leave empty'}</label>
              <label className="check"><input type="radio" checked={govMode === 'set'} onChange={() => setGovMode('set')} /> {organiser.has_gov_id ? 'Replace it' : 'Add one'}</label>
              {organiser.has_gov_id && <label className="check"><input type="radio" checked={govMode === 'remove'} onChange={() => setGovMode('remove')} /> Remove it</label>}
            </div>
          )}
          {govMode === 'set' && (
            <input className="input mono" autoComplete="off" placeholder="e.g. C01X00T47" value={govId} onChange={(e) => setGovId(e.target.value)} />
          )}
          <div className="small muted">Write-only: once saved it is encrypted and shown only to Admins, and each view is recorded in the audit history.</div>
        </fieldset>
        {error && <div className="callout brick">{error}</div>}
      </div>
    </Dialog>
  );
}
