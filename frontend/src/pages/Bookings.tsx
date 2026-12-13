import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { useRef, useState, type DragEvent } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { Dialog, Empty, Field, PageHead, Spinner, StatusPill, useDebounced, useToast } from '../components/ui';
import { api, ApiError, qs } from '../lib/api';
import { useDirectory, useMe, useRole } from '../lib/auth';
import { EVENT_TYPE_LABEL, EVENT_TYPES, fmtSchedule, PRIORITY_LABEL, scheduleIn, STATUS_LABEL, STATUS_ORDER } from '../lib/format';
import type { BookingListItem, Status, Venue } from '../lib/types';

const SORTS: Record<string, string> = {
  start_at: 'Event start',
  updated_at: 'Last changed',
  created_at: 'Requested',
  event_name: 'Event name',
  expected_attendees: 'Attendees',
  status: 'Status',
};

export function useVenues() {
  return useQuery({ queryKey: ['venues'], queryFn: () => api.get<{ venues: Venue[] }>('/venues').then((r) => r.venues), staleTime: 60_000 });
}

export function BookingsPage({ waitingForMe }: { waitingForMe?: boolean }) {
  const { user } = useMe();
  const { canManage } = useRole();
  const nav = useNavigate();
  const toast = useToast();
  const [params, setParams] = useSearchParams();
  const venues = useVenues();
  const directory = useDirectory();
  const [uploadOpen, setUploadOpen] = useState(() => params.get('upload') === '1');

  const get = (k: string) => params.get(k) ?? '';
  const statuses = get('status') ? (get('status').split(',') as Status[]) : [];
  const search = get('q');
  const debouncedQ = useDebounced(search);
  const filters = {
    status: statuses,
    venue: get('venue'),
    room: get('room'),
    approver: get('approver'),
    event_type: get('event_type'),
    from: get('from'),
    to: get('to'),
    q: debouncedQ,
    waiting_for_me: waitingForMe ? 'true' : '',
    processing: get('processing'),
  };
  const sort = get('sort') || (waitingForMe ? 'start_at' : 'updated_at');
  const dir = get('dir') || (waitingForMe ? 'asc' : 'desc');
  const page = Number(get('page') || 1);
  const pageSize = 25;

  const set = (changes: Record<string, string | null>) => {
    const next = new URLSearchParams(params);
    for (const [k, v] of Object.entries(changes)) {
      if (v) next.set(k, v);
      else next.delete(k);
    }
    if (!('page' in changes)) next.delete('page');
    setParams(next, { replace: true });
  };

  const list = useQuery({
    queryKey: ['bookings', 'list', filters, sort, dir, page],
    queryFn: () => api.get<{ items: BookingListItem[]; total: number }>(`/bookings${qs({ ...filters, sort, dir, page, page_size: pageSize })}`),
    placeholderData: keepPreviousData,
  });

  const rooms = (venues.data ?? []).flatMap((v) => v.rooms.map((r) => ({ ...r, venue: v.name }))).filter((r) => !filters.venue || String(r.venue_id) === filters.venue);
  const approvers = (directory.data ?? []).filter((u) => u.role !== 'coordinator');
  const total = list.data?.total ?? 0;
  const pages = Math.max(1, Math.ceil(total / pageSize));
  const anyFilter = Object.entries(filters).some(([k, v]) => k !== 'waiting_for_me' && (Array.isArray(v) ? v.length : v));

  async function exportCsv() {
    try {
      const clean = Object.fromEntries(Object.entries(filters).filter(([, v]) => (Array.isArray(v) ? v.length : v)));
      await api.post('/reports/exports', { filters: clean });
      toast(
        <>
          Export started. You'll be told when it's ready, or see <Link to="/exports">Exports</Link>.
        </>,
      );
    } catch (err) {
      toast(err instanceof ApiError ? err.message : 'Could not start the export.', 'error');
    }
  }

  const toggleStatus = (s: Status) => set({ status: (statuses.includes(s) ? statuses.filter((x) => x !== s) : [...statuses, s]).join(',') || null });
  const sortBy = (key: string) => set({ sort: key, dir: sort === key && dir === 'asc' ? 'desc' : 'asc' });

  return (
    <div className="page">
      <PageHead
        title={waitingForMe ? 'Waiting for me' : 'Bookings'}
        actions={
          <>
            <button className="btn" onClick={exportCsv} disabled={!total}>
              Export CSV
            </button>
            {canManage && !waitingForMe && (
              <button className="btn primary" onClick={() => setUploadOpen(true)}>
                Upload request
              </button>
            )}
          </>
        }
      >
        {waitingForMe
          ? 'Holds that need your approval, most urgent first by event date.'
          : `Event times are shown in each venue's local time; your own timezone is ${user.timezone}.`}
      </PageHead>

      <div className="chips" style={{ marginBottom: 12 }}>
        {STATUS_ORDER.map((s) => (
          <button key={s} className={`chip ${statuses.includes(s) ? 'on' : ''}`} onClick={() => toggleStatus(s)}>
            {STATUS_LABEL[s]}
          </button>
        ))}
      </div>
      <div className="filters row wrap" style={{ alignItems: 'flex-end', marginBottom: 16 }}>
        <Field label="Search" className="wide">
          <input className="input" placeholder="Event, organiser, company, reference or #id" value={search} onChange={(e) => set({ q: e.target.value })} />
        </Field>
        <Field label="Venue">
          <select className="select" value={filters.venue} onChange={(e) => set({ venue: e.target.value, room: null })}>
            <option value="">All venues</option>
            {venues.data?.map((v) => (
              <option key={v.id} value={v.id}>
                {v.name}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Room">
          <select className="select" value={filters.room} onChange={(e) => set({ room: e.target.value })}>
            <option value="">All rooms</option>
            {rooms.map((r) => (
              <option key={r.id} value={r.id}>
                {r.name} · {r.venue}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Event type">
          <select className="select" value={filters.event_type} onChange={(e) => set({ event_type: e.target.value })}>
            <option value="">Any type</option>
            {EVENT_TYPES.map((t) => (
              <option key={t} value={t}>
                {EVENT_TYPE_LABEL[t]}
              </option>
            ))}
          </select>
        </Field>
        {!waitingForMe && (
          <Field label="Approver">
            <select className="select" value={filters.approver} onChange={(e) => set({ approver: e.target.value })}>
              <option value="">Anyone</option>
              {approvers.map((u) => (
                <option key={u.id} value={u.id}>
                  {u.name}
                </option>
              ))}
            </select>
          </Field>
        )}
        <Field label="Event from" className="date">
          <input className="input" type="date" value={filters.from} onChange={(e) => set({ from: e.target.value })} />
        </Field>
        <Field label="to" className="date">
          <input className="input" type="date" value={filters.to} onChange={(e) => set({ to: e.target.value })} />
        </Field>
        {anyFilter && (
          <button className="btn ghost sm" style={{ marginBottom: 3 }} onClick={() => setParams({}, { replace: true })}>
            Clear
          </button>
        )}
      </div>

      <section className="panel">
        {list.isLoading ? (
          <div className="empty">
            <Spinner />
          </div>
        ) : !list.data?.items.length ? (
          <Empty title={waitingForMe ? 'Nothing is waiting for you' : anyFilter ? 'No bookings match these filters' : 'No bookings yet'}>
            {!waitingForMe && canManage && !anyFilter && 'Upload a booking request PDF to get started.'}
          </Empty>
        ) : (
          <table className="ledger">
            <thead>
              <tr>
                <SortTh k="event_name" label="Event" sort={sort} dir={dir} onSort={sortBy} />
                <SortTh k="start_at" label="When (venue time)" sort={sort} dir={dir} onSort={sortBy} />
                <th>Room</th>
                <SortTh k="expected_attendees" label="People" sort={sort} dir={dir} onSort={sortBy} right />
                <SortTh k="status" label="Status" sort={sort} dir={dir} onSort={sortBy} />
              </tr>
            </thead>
            <tbody>
              {list.data.items.map((b) => {
                const alt = scheduleIn(b.schedule, user.timezone);
                return (
                  <tr key={b.id} className="clickable" onClick={() => nav(`/bookings/${b.id}`)}>
                    <td className="title-cell">
                      <Link to={`/bookings/${b.id}`} onClick={(e) => e.stopPropagation()}>
                        {b.event_name ?? (b.processing_status === 'pending' || b.processing_status === 'processing' ? 'Reading request…' : 'Untitled request')}
                      </Link>
                      <div className="sub">
                        #{b.id}
                        {b.organiser_name && ` · ${b.organiser_name}`}
                        {b.company && ` · ${b.company}`}
                        {b.event_type && ` · ${EVENT_TYPE_LABEL[b.event_type]}`}
                      </div>
                    </td>
                    <td>
                      <div className="num">{fmtSchedule(b.schedule)}</div>
                      {alt && <div className="when-alt">{alt} (you)</div>}
                    </td>
                    <td>
                      {b.room ? (
                        <>
                          {b.room.name}
                          <div className="sub small muted">{b.venue?.name}</div>
                        </>
                      ) : (
                        <span className="muted">-</span>
                      )}
                    </td>
                    <td className="r num">
                      {b.expected_attendees ?? '-'}
                      {b.room && b.expected_attendees && b.expected_attendees > b.room.capacity && (
                        <div className="small" style={{ color: 'var(--danger)' }} title={`Room capacity ${b.room.capacity}`}>
                          over capacity
                        </div>
                      )}
                    </td>
                    <td>
                      <StatusPill status={b.status} />
                      {b.priority && b.priority !== 'normal' && <div className={`prio ${b.priority}`}>{PRIORITY_LABEL[b.priority]}</div>}
                      {b.processing_status === 'failed' && <div className="small" style={{ color: 'var(--danger)' }}>Could not read PDF</div>}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
        <div className="table-foot">
          <span className="muted small">
            {total.toLocaleString()} booking{total === 1 ? '' : 's'}
            {list.isFetching && !list.isLoading && ' · updating…'}
          </span>
          <div className="pager">
            <select className="select" value={sort} onChange={(e) => set({ sort: e.target.value })} aria-label="Sort by">
              {Object.entries(SORTS).map(([k, l]) => (
                <option key={k} value={k}>
                  Sort: {l}
                </option>
              ))}
            </select>
            <button className="btn sm" onClick={() => set({ dir: dir === 'asc' ? 'desc' : 'asc' })}>
              {dir === 'asc' ? '↑ Ascending' : '↓ Descending'}
            </button>
            <button className="btn sm" disabled={page <= 1} onClick={() => set({ page: String(page - 1) })}>
              Previous
            </button>
            <span className="small num">
              {page} / {pages.toLocaleString()}
            </span>
            <button className="btn sm" disabled={page >= pages} onClick={() => set({ page: String(page + 1) })}>
              Next
            </button>
          </div>
        </div>
      </section>

      <UploadDialog open={uploadOpen} onClose={() => { setUploadOpen(false); if (params.get('upload')) set({ upload: null }); }} />
    </div>
  );
}

function SortTh({ k, label, sort, dir, onSort, right }: { k: string; label: string; sort: string; dir: string; onSort: (k: string) => void; right?: boolean }) {
  return (
    <th className={`sortable ${right ? 'r' : ''}`} onClick={() => onSort(k)} aria-sort={sort === k ? (dir === 'asc' ? 'ascending' : 'descending') : undefined}>
      {label} {sort === k && <span className="arrow">{dir === 'asc' ? '↑' : '↓'}</span>}
    </th>
  );
}

function UploadDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const nav = useNavigate();
  const toast = useToast();
  const input = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File | null>(null);
  const [ref, setRef] = useState('');
  const [over, setOver] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const pick = (f: File | undefined) => {
    setError(null);
    if (!f) return;
    if (f.type !== 'application/pdf' && !f.name.toLowerCase().endsWith('.pdf')) return setError('Choose a PDF file.');
    if (f.size > 10 * 1024 * 1024) return setError('The file is larger than 10 MB.');
    setFile(f);
  };
  const onDrop = (e: DragEvent) => {
    e.preventDefault();
    setOver(false);
    pick(e.dataTransfer.files[0]);
  };
  const close = () => {
    setFile(null);
    setRef('');
    setError(null);
    onClose();
  };
  async function submit() {
    if (!file) return;
    setBusy(true);
    try {
      const { id } = await api.upload<{ id: number }>('/bookings', file, { external_ref: ref });
      toast('Request uploaded. Heron is reading it now.');
      close();
      nav(`/bookings/${id}`);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Upload failed.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog
      open={open}
      onClose={close}
      title="Upload a booking request"
      description="A PDF up to 10 MB. Heron reads the organiser, event, date, times, attendees and preferred room, and you check them before placing a hold."
      footer={
        <>
          <button className="btn ghost" onClick={close}>
            Cancel
          </button>
          <button className="btn primary" disabled={!file || busy} onClick={submit}>
            {busy ? 'Uploading…' : 'Upload'}
          </button>
        </>
      }
    >
      <div className="stack">
        <div
          className={`drop ${over ? 'over' : ''}`}
          onDragOver={(e) => {
            e.preventDefault();
            setOver(true);
          }}
          onDragLeave={() => setOver(false)}
          onDrop={onDrop}
          onClick={() => input.current?.click()}
          role="button"
          tabIndex={0}
        >
          {file ? (
            <>
              <b>{file.name}</b>
              <div className="small muted">{(file.size / 1024).toFixed(0)} KB · click to choose another</div>
            </>
          ) : (
            <>
              <b>Drop a PDF here</b>
              <div className="small muted">or click to choose a file</div>
            </>
          )}
          <input ref={input} type="file" accept="application/pdf,.pdf" hidden onChange={(e) => pick(e.target.files?.[0])} />
        </div>
        <Field label="External reference (optional)" hint="Your ticketing or CRM reference, if any.">
          <input className="input" value={ref} onChange={(e) => setRef(e.target.value)} maxLength={255} />
        </Field>
        {error && <div className="callout brick">{error}</div>}
      </div>
    </Dialog>
  );
}
