import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Link, useParams } from 'react-router-dom';
import { Avatar, ChangeList, Confidence, Dialog, Empty, Field, Spinner, StatusPill, useToast } from '../components/ui';
import { api, ApiError } from '../lib/api';
import { useDirectory, useMe } from '../lib/auth';
import {
  bytes,
  EVENT_TYPE_LABEL,
  EVENT_TYPES,
  fmtDate,
  fmtDateTime,
  fmtDuration,
  fmtRelative,
  fmtSchedule,
  fmtTime,
  PRIORITY_LABEL,
  ROLE_LABEL,
  scheduleIn,
  tzShort,
} from '../lib/format';
import { usePresence, useSocketEvent, type BookingChanged } from '../lib/socket';
import type { AuditEvent, BookingDetail, BookingResponse, Organiser, Venue } from '../lib/types';
import { useVenues } from './Bookings';

type Values = {
  event_name: string;
  event_type: string;
  organiser_name: string;
  company: string;
  contact_email: string;
  event_date: string;
  start_time: string;
  end_time: string;
  expected_attendees: string;
  room_id: string;
  organiser_id: string;
  notes: string;
  external_ref: string;
};

function valuesOf(b: BookingDetail): Values {
  return {
    event_name: b.event_name ?? '',
    event_type: b.event_type ?? '',
    organiser_name: b.organiser_name ?? '',
    company: b.company ?? '',
    contact_email: b.contact_email ?? '',
    event_date: b.schedule.date ?? '',
    start_time: b.schedule.start_time ?? '',
    end_time: b.schedule.end_time ?? '',
    expected_attendees: b.expected_attendees?.toString() ?? '',
    room_id: b.room?.id.toString() ?? '',
    organiser_id: b.organiser?.id.toString() ?? '',
    notes: b.notes ?? '',
    external_ref: b.external_ref ?? '',
  };
}

function toPatch(v: Values, keys: (keyof Values)[]) {
  const out: Record<string, unknown> = {};
  for (const k of keys) {
    const raw = v[k].trim();
    if (k === 'expected_attendees' || k === 'room_id' || k === 'organiser_id') out[k] = raw ? Number(raw) : null;
    else out[k] = raw || null;
  }
  return out;
}

const errorText = (err: unknown) => (err instanceof ApiError ? err.message : 'Something went wrong.');

export function BookingPage() {
  const id = Number(useParams().id);
  const { user } = useMe();
  const qc = useQueryClient();
  const toast = useToast();
  const viewers = usePresence(id);
  const q = useQuery({ queryKey: ['booking', id], queryFn: () => api.get<BookingResponse>(`/bookings/${id}`) });
  const [remoteChange, setRemoteChange] = useState<BookingChanged | null>(null);
  const [editing, setEditing] = useState(false);

  useSocketEvent<BookingChanged>('booking:changed', (e) => {
    if (e.bookingId !== id) return;
    qc.invalidateQueries({ queryKey: ['booking-history', id] });
    qc.invalidateQueries({ queryKey: ['booking-comments', id] });
    if (q.data && e.version === q.data.booking.version) return;
    if (editing) setRemoteChange(e);
    else {
      qc.invalidateQueries({ queryKey: ['booking', id] });
      if (e.kind !== 'comment' && e.kind !== 'processing') toast(`${e.by} updated this booking.`);
    }
  });

  if (q.isLoading) return <div className="page"><div className="empty"><Spinner /></div></div>;
  if (q.error || !q.data)
    return (
      <div className="page">
        <Empty title="Booking not found">
          It may not exist, or you may not have access. <Link to="/bookings">Back to bookings</Link>
        </Empty>
      </div>
    );

  const { booking: b, rounds, documents } = q.data;
  const others = viewers.filter((v) => v.userId !== user.id);
  const reload = () => {
    setRemoteChange(null);
    return qc.invalidateQueries({ queryKey: ['booking', id] });
  };
  const current = rounds[0];

  return (
    <div className="page">
      <header className="detail-head">
        <div className="crumbs small muted">
          <Link to="/bookings">Bookings</Link> / #{b.id}
          {b.external_ref && <> · ref <span className="mono">{b.external_ref}</span></>}
        </div>
        <div className="row between" style={{ alignItems: 'flex-start' }}>
          <div>
            <h1>{b.event_name ?? (b.processing_status === 'done' || b.processing_status === 'failed' ? 'Untitled request' : 'Reading request…')}</h1>
            <div className="meta row wrap">
              <StatusPill status={b.status} large />
              {b.status === 'held' && current?.priority && <span className={`prio ${current.priority}`}>{PRIORITY_LABEL[current.priority]} priority</span>}
              {b.event_type && <span className="tag">{EVENT_TYPE_LABEL[b.event_type]}</span>}
              {b.room && (
                <span className="ink-2">
                  {b.room.name} · {b.venue?.name}
                </span>
              )}
              <span className="sep" />
              <span className="ink-2 num">{fmtSchedule(b.schedule)}</span>
            </div>
          </div>
          {others.length > 0 && (
            <div className="viewers" title={others.map((v) => v.name).join(', ')}>
              <span className="small muted">Also viewing</span>
              <span className="stack">
                {others.slice(0, 4).map((v) => (
                  <Avatar key={v.userId} id={v.userId} name={v.name} small />
                ))}
              </span>
            </div>
          )}
        </div>
      </header>

      {remoteChange && (
        <div className="callout ochre" role="alert" style={{ marginBottom: 16 }}>
          <div className="row between">
            <span>
              <b>{remoteChange.by}</b> changed this booking while you were editing. Reload to see their changes before saving yours.
            </span>
            <button className="btn sm" onClick={() => { setEditing(false); reload(); }}>
              Reload
            </button>
          </div>
        </div>
      )}

      <StatusCallouts data={q.data} onReload={reload} />

      <div className="detail-grid">
        <div className="stack">
          <DetailsPanel key={b.version} data={q.data} editing={editing} setEditing={setEditing} onSaved={reload} />
          <SchedulePanel b={b} />
          <ApprovalsPanel data={q.data} onDone={reload} />
          <CommentsPanel bookingId={id} />
          <HistoryPanel bookingId={id} />
        </div>
        <aside className="rail">
          <ActionsPanel data={q.data} onDone={reload} />
          <section className="panel">
            <div className="panel-head"><h3>Request document</h3></div>
            <div className="panel-body">
              {documents.length ? (
                <ul className="docs" style={{ listStyle: 'none', padding: 0, margin: 0 }}>
                  {documents.map((d) => (
                    <li key={d.id}>
                      <span className="doc-icon" />
                      <div style={{ minWidth: 0 }}>
                        <a href={`/api/bookings/${id}/documents/${d.id}/file`} target="_blank" rel="noreferrer">
                          {d.filename}
                        </a>
                        <div className="small muted">
                          {bytes(d.size_bytes)}
                          {d.page_count ? ` · ${d.page_count} page${d.page_count === 1 ? '' : 's'}` : ''} · {d.uploaded_by_name ?? d.uploaded_by_key_name ?? 'API'} ·{' '}
                          {fmtRelative(d.created_at)}
                        </div>
                        <DocText bookingId={id} docId={d.id} />
                      </div>
                    </li>
                  ))}
                </ul>
              ) : (
                <span className="muted">No document.</span>
              )}
            </div>
          </section>
          {b.extraction && (
            <section className="panel">
              <div className="panel-head"><h3>What the reader found</h3></div>
              <div className="panel-body small stack-sm">
                <div className="muted">
                  {b.extraction.engine} · {fmtDateTime(b.extraction.extracted_at, user.timezone)}
                </div>
                {b.extraction.warnings.length > 0 && (
                  <ul style={{ margin: 0, paddingLeft: 18 }}>
                    {b.extraction.warnings.map((w, i) => <li key={i}>{w}</li>)}
                  </ul>
                )}
                {b.extraction.fields.event_type?.value && (
                  <div>
                    Suggested type: <b>{EVENT_TYPE_LABEL[b.extraction.fields.event_type.value as keyof typeof EVENT_TYPE_LABEL] ?? b.extraction.fields.event_type.value}</b>{' '}
                    <Confidence value={b.extraction.fields.event_type.confidence} source={b.extraction.fields.event_type.source} />{' '}
                    <span className="muted">{Math.round(b.extraction.fields.event_type.confidence * 100)}%</span>
                  </div>
                )}
              </div>
            </section>
          )}
          <section className="panel">
            <div className="panel-body small stack-sm">
              <div>
                Requested {fmtDateTime(b.created_at, user.timezone)} by {b.created_by?.name ?? 'unknown'}
                {b.created_by?.type === 'api_key' && <span className="tag ochre" style={{ marginLeft: 6 }}>API</span>}
              </div>
              {b.held_by && <div>Held by {b.held_by.name}{b.held_at && `, ${fmtDateTime(b.held_at, user.timezone)}`}</div>}
              {b.confirmed_at && <div>Confirmed {fmtDateTime(b.confirmed_at, user.timezone)}</div>}
              {b.completed_at && <div>Completed {fmtDateTime(b.completed_at, user.timezone)}</div>}
              {b.cancelled_at && <div>Cancelled {fmtDateTime(b.cancelled_at, user.timezone)}</div>}
              <div className="muted">Version {b.version} · times in {user.timezone}</div>
            </div>
          </section>
        </aside>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------

function StatusCallouts({ data, onReload }: { data: BookingResponse; onReload: () => void }) {
  const { booking: b, permissions: p } = data;
  const toast = useToast();
  const out: ReactNode[] = [];
  if (b.processing_status === 'pending' || b.processing_status === 'processing')
    out.push(
      <div key="p" className="callout">
        <span className="processing"><Spinner /> Reading the request PDF. Values appear here as soon as it's done.</span>
      </div>,
    );
  if (b.processing_status === 'failed')
    out.push(
      <div key="f" className="callout brick">
        <div className="row between">
          <span>
            <b>The PDF could not be read.</b> {b.processing_error} You can still fill in the values by hand.
          </span>
          {p.read_again && (
            <button
              className="btn sm"
              onClick={() =>
                api
                  .post(`/bookings/${b.id}/read-again`)
                  .then(onReload)
                  .catch((e) => toast(errorText(e), 'error'))
              }
            >
              Read again
            </button>
          )}
        </div>
      </div>,
    );
  if (b.status === 'requested' && b.return_comment)
    out.push(
      <div key="r" className="callout ochre">
        <b>Returned for changes:</b> {b.return_comment}
      </div>,
    );
  if (b.status === 'declined')
    out.push(
      <div key="d" className="callout brick">
        <b>Declined.</b> {b.decline_reason}
        {b.decided_rule && <div className="small" style={{ marginTop: 4 }}>Decided by rule: {b.decided_rule.name}</div>}
      </div>,
    );
  if (b.status === 'cancelled')
    out.push(
      <div key="c" className="callout">
        <b>Cancelled.</b> {b.cancel_reason}
      </div>,
    );
  if (b.room && b.expected_attendees && b.expected_attendees > b.room.capacity)
    out.push(
      <div key="cap" className="callout ochre">
        {b.expected_attendees} people expected, but {b.room.name} holds {b.room.capacity}. Consider a bigger room.
      </div>,
    );
  return out.length ? <div className="stack-sm" style={{ marginBottom: 16 }}>{out}</div> : null;
}

// ---------------------------------------------------------------------------

const FIELD_SOURCE: Partial<Record<keyof Values, string>> = {
  event_name: 'event_name',
  event_type: 'event_type',
  organiser_name: 'organiser_name',
  company: 'company',
  contact_email: 'contact_email',
  event_date: 'event_date',
  start_time: 'start_time',
  end_time: 'end_time',
  expected_attendees: 'expected_attendees',
  room_id: 'preferred_room',
};

function DetailsPanel({
  data,
  editing,
  setEditing,
  onSaved,
}: {
  data: BookingResponse;
  editing: boolean;
  setEditing: (v: boolean) => void;
  onSaved: () => void;
}) {
  const { booking: b, permissions: p } = data;
  const toast = useToast();
  const venues = useVenues();
  const organisers = useQuery({
    queryKey: ['organisers', 'all'],
    queryFn: () => api.get<{ organisers: Organiser[] }>('/organisers').then((r) => r.organisers),
    enabled: editing,
  });
  const [v, setV] = useState<Values>(() => valuesOf(b));
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const fields = b.extraction?.fields ?? {};
  const set = (k: keyof Values) => (e: { target: { value: string } }) => setV((x) => ({ ...x, [k]: e.target.value }));

  const conf = (k: keyof Values) => {
    const src = FIELD_SOURCE[k];
    const f = src ? fields[src] : undefined;
    if (!f) return null;
    return <Confidence value={f.confidence} source={f.source} />;
  };

  async function save() {
    setBusy(true);
    setErr(null);
    try {
      const keys = Object.keys(v) as (keyof Values)[];
      const before = valuesOf(b);
      const changed = keys.filter((k) => v[k] !== before[k]);
      if (changed.length) await api.patch(`/bookings/${b.id}`, { version: b.version, ...toPatch(v, changed) });
      setEditing(false);
      toast('Saved.');
      onSaved();
    } catch (e) {
      if (e instanceof ApiError && e.isStale) setErr('Someone else saved a change first. Reload to see it, then make your edit again.');
      else setErr(errorText(e));
    } finally {
      setBusy(false);
    }
  }

  const roomOptions = (venues.data ?? []).map((ven: Venue) => (
    <optgroup key={ven.id} label={`${ven.name} (${ven.timezone})`}>
      {ven.rooms.map((r) => (
        <option key={r.id} value={r.id}>
          {r.name} · seats {r.capacity}
        </option>
      ))}
    </optgroup>
  ));
  const preferred = fields.preferred_room?.value;

  if (!editing) {
    const row = (label: string, k: keyof Values, value: ReactNode) => (
      <div className={`term ${(fields[FIELD_SOURCE[k] ?? '']?.confidence ?? 1) < 0.6 && b.status === 'requested' ? 'check-me' : ''}`}>
        <dt>
          {label} {b.status === 'requested' && conf(k)}
        </dt>
        <dd className={value === null || value === '' || value === undefined ? 'missing' : ''}>{value === null || value === '' || value === undefined ? 'Not set' : value}</dd>
      </div>
    );
    return (
      <section className="panel">
        <div className="panel-head row between">
          <h2>Booking details</h2>
          {(p.edit || p.reschedule) && (
            <button className="btn sm" onClick={() => { setV(valuesOf(b)); setEditing(true); }}>
              {p.edit ? 'Edit' : 'Reschedule or move'}
            </button>
          )}
        </div>
        <dl className="terms">
          {row('Event', 'event_name', b.event_name)}
          {row('Event type', 'event_type', b.event_type ? EVENT_TYPE_LABEL[b.event_type] : null)}
          {row('Organiser', 'organiser_name', b.organiser_name)}
          {row('Company', 'company', b.company)}
          {row('Email', 'contact_email', b.contact_email)}
          <div className="term">
            <dt>Organiser record</dt>
            <dd className={b.organiser ? '' : 'missing'}>{b.organiser ? `${b.organiser.name}${b.organiser.company ? `, ${b.organiser.company}` : ''}` : 'Not linked'}</dd>
          </div>
          {row('Date', 'event_date', b.schedule.date ? fmtDate(b.schedule.date, true) : null)}
          {row('Start', 'start_time', b.schedule.start_time)}
          {row('End', 'end_time', b.schedule.end_time ? `${b.schedule.end_time}${b.schedule.ends_next_day ? ' (next day)' : ''}` : null)}
          {row('Attendees', 'expected_attendees', b.expected_attendees)}
          {row('Room', 'room_id', b.room ? `${b.room.name}, ${b.venue?.name}` : null)}
          {b.preferred_room && (!b.room || b.room.name !== b.preferred_room) && (
            <div className="term">
              <dt>Room asked for</dt>
              <dd>{b.preferred_room}</dd>
            </div>
          )}
          <div className="term" style={{ gridColumn: '1 / -1' }}>
            <dt>Notes</dt>
            <dd className={b.notes ? '' : 'missing'} style={{ whiteSpace: 'pre-wrap' }}>{b.notes || 'None'}</dd>
          </div>
        </dl>
      </section>
    );
  }

  const scheduleOnly = !p.edit;
  return (
    <section className="panel">
      <div className="panel-head">
        <h2>{scheduleOnly ? 'Reschedule or move' : 'Edit booking details'}</h2>
      </div>
      <div className="panel-body stack">
        {scheduleOnly && (
          <div className="callout">
            This booking is {b.status}. You can change its date, times and room; Heron checks the new slot is free. Approvals already given stay in place.
          </div>
        )}
        <div className="form-grid">
          {!scheduleOnly && (
            <>
              <Field label="Event name" className="span-2">
                <span className="row">{conf('event_name')}<input className="input" value={v.event_name} onChange={set('event_name')} /></span>
              </Field>
              <Field label="Event type" hint={fields.event_type?.value ? `Suggested: ${EVENT_TYPE_LABEL[fields.event_type.value as keyof typeof EVENT_TYPE_LABEL]} (${Math.round(fields.event_type.confidence * 100)}%)` : undefined}>
                <select className="select" value={v.event_type} onChange={set('event_type')}>
                  <option value="">Choose…</option>
                  {EVENT_TYPES.map((t) => <option key={t} value={t}>{EVENT_TYPE_LABEL[t]}</option>)}
                </select>
              </Field>
              <Field label="Expected attendees">
                <span className="row">{conf('expected_attendees')}<input className="input num" inputMode="numeric" value={v.expected_attendees} onChange={(e) => setV((x) => ({ ...x, expected_attendees: e.target.value.replace(/\D/g, '') }))} /></span>
              </Field>
              <Field label="Organiser name">
                <span className="row">{conf('organiser_name')}<input className="input" value={v.organiser_name} onChange={set('organiser_name')} /></span>
              </Field>
              <Field label="Company">
                <span className="row">{conf('company')}<input className="input" value={v.company} onChange={set('company')} /></span>
              </Field>
              <Field label="Contact email">
                <span className="row">{conf('contact_email')}<input className="input" type="email" value={v.contact_email} onChange={set('contact_email')} /></span>
              </Field>
              <Field label="Organiser record" hint={<Link to="/organisers">Manage organisers</Link>}>
                <select className="select" value={v.organiser_id} onChange={set('organiser_id')}>
                  <option value="">Not linked</option>
                  {organisers.data?.map((o) => (
                    <option key={o.id} value={o.id}>
                      {o.name}{o.company ? `, ${o.company}` : ''}{o.email ? ` <${o.email}>` : ''}
                    </option>
                  ))}
                </select>
              </Field>
            </>
          )}
          <Field label="Date (venue time)">
            <span className="row">{!scheduleOnly && conf('event_date')}<input className="input" type="date" value={v.event_date} onChange={set('event_date')} /></span>
          </Field>
          <Field label="Room" hint={preferred && !scheduleOnly ? `Request asked for: ${preferred}` : undefined}>
            <span className="row">{!scheduleOnly && conf('room_id')}
              <select className="select" value={v.room_id} onChange={set('room_id')}>
                <option value="">No room yet</option>
                {roomOptions}
              </select>
            </span>
          </Field>
          <Field label="Start (24-hour)">
            <span className="row">{!scheduleOnly && conf('start_time')}<input className="input num" type="time" value={v.start_time} onChange={set('start_time')} /></span>
          </Field>
          <Field label="End (24-hour)" hint="An end before the start means the event runs past midnight.">
            <span className="row">{!scheduleOnly && conf('end_time')}<input className="input num" type="time" value={v.end_time} onChange={set('end_time')} /></span>
          </Field>
          <Field label="Notes" className="span-2">
            <textarea className="textarea" rows={3} value={v.notes} onChange={set('notes')} />
          </Field>
          {!scheduleOnly && (
            <Field label="External reference">
              <input className="input mono" value={v.external_ref} onChange={set('external_ref')} />
            </Field>
          )}
        </div>
        {err && <div className="callout brick">{err}</div>}
        <div className="row">
          <button className="btn primary" disabled={busy} onClick={save}>{busy ? 'Saving…' : 'Save'}</button>
          <button className="btn ghost" onClick={() => setEditing(false)}>Cancel</button>
        </div>
      </div>
    </section>
  );
}

// ---------------------------------------------------------------------------

function SchedulePanel({ b }: { b: BookingDetail }) {
  const { user } = useMe();
  const s = b.schedule;
  if (!s.start || !s.end || !s.timezone) return null;
  const alt = scheduleIn(s, user.timezone);
  const wall = (() => {
    const [sh, sm] = s.start_time!.split(':').map(Number);
    const [eh, em] = s.end_time!.split(':').map(Number);
    let m = eh! * 60 + em! - (sh! * 60 + sm!);
    if (m <= 0) m += 24 * 60;
    return m;
  })();
  return (
    <section className="panel">
      <div className="panel-head"><h3>When</h3></div>
      <div className="panel-body">
        <dl className="kv">
          <dt>Venue time</dt>
          <dd>
            {fmtSchedule(s)} <span className="muted">{tzShort(s.timezone, s.start)} · {s.timezone}</span>
          </dd>
          {alt && (
            <>
              <dt>Your time</dt>
              <dd>{alt} <span className="muted">{user.timezone}</span></dd>
            </>
          )}
          <dt>Real duration</dt>
          <dd>
            {fmtDuration(s.duration_minutes)}
            {s.duration_minutes !== null && s.duration_minutes !== wall && (
              <span className="tag ochre" style={{ marginLeft: 8 }}>
                clocks change during this event ({fmtDuration(wall)} on the clock)
              </span>
            )}
          </dd>
          <dt>Room busy until</dt>
          <dd>
            {s.occupied_until ? `${fmtTime(s.occupied_until, s.timezone)}${s.ends_next_day ? ` on ${fmtDate(s.end_date)}` : ''}` : '-'}{' '}
            <span className="muted">including {s.changeover_minutes ?? 0} min changeover</span>
          </dd>
          <dt>ISO 8601</dt>
          <dd className="mono small">{s.start} → {s.end}</dd>
        </dl>
      </div>
    </section>
  );
}

// ---------------------------------------------------------------------------

function ActionsPanel({ data, onDone }: { data: BookingResponse; onDone: () => void }) {
  const { booking: b, permissions: p, rounds } = data;
  const toast = useToast();
  const [dialog, setDialog] = useState<null | 'approve' | 'decline' | 'return' | 'cancel' | 'reassign'>(null);
  const [busy, setBusy] = useState(false);

  async function run(fn: () => Promise<unknown>, ok: string) {
    setBusy(true);
    try {
      await fn();
      toast(ok);
      onDone();
    } catch (e) {
      toast(errorText(e), 'error');
      if (e instanceof ApiError && e.isStale) onDone();
    } finally {
      setBusy(false);
    }
  }

  const any = p.hold || p.decide || p.cancel || p.complete || p.reassign;
  const round = rounds[0];
  return (
    <section className="panel">
      <div className="panel-head"><h3>Next step</h3></div>
      <div className="panel-body stack-sm">
        {p.hold && (
          <>
            <button
              className="btn primary"
              style={{ width: '100%' }}
              disabled={busy}
              onClick={() =>
                run(async () => {
                  const r = await api.post<{ status: string; rule: string }>(`/bookings/${b.id}/hold`, { version: b.version });
                  if (r.status === 'declined') toast(`Declined automatically by "${r.rule}".`, 'error');
                }, 'Hold placed. Approvers have been notified.')
              }
            >
              Place hold
            </button>
            <div className="small muted">Checks the room is free (with changeover) and sends it to the approvers the rules pick.</div>
          </>
        )}
        {p.decide && (
          <>
            <div className="small">
              Your approval is needed{round ? ` (${round.approved_count} of ${round.required_approvals} given)` : ''}.
            </div>
            <div className="row">
              <button className="btn primary" disabled={busy} onClick={() => setDialog('approve')}>Approve</button>
              <button className="btn" disabled={busy} onClick={() => setDialog('return')}>Return</button>
              <button className="btn danger" disabled={busy} onClick={() => setDialog('decline')}>Decline</button>
            </div>
          </>
        )}
        {b.status === 'held' && !p.decide && round && (
          <div className="small muted">
            Waiting for {round.required_approvals - round.approved_count} more approval{round.required_approvals - round.approved_count === 1 ? '' : 's'}.
          </div>
        )}
        {p.complete && (
          <button className="btn" disabled={busy} onClick={() => run(() => api.post(`/bookings/${b.id}/complete`, { version: b.version }), 'Marked completed.')}>
            Mark completed
          </button>
        )}
        {p.reassign && <button className="btn" onClick={() => setDialog('reassign')}>Reassign approval</button>}
        {p.cancel && <button className="btn danger" onClick={() => setDialog('cancel')}>Cancel booking</button>}
        {!any && <div className="small muted">Nothing for you to do here right now.</div>}
      </div>
      {(dialog === 'approve' || dialog === 'decline' || dialog === 'return' || dialog === 'cancel') && (
        <ReasonDialog
          kind={dialog}
          onClose={() => setDialog(null)}
          onSubmit={(comment) =>
            run(
              () =>
                dialog === 'cancel'
                  ? api.post(`/bookings/${b.id}/cancel`, { reason: comment, version: b.version })
                  : api.post(`/bookings/${b.id}/decision`, { decision: dialog, comment: comment || undefined }),
              dialog === 'approve' ? 'Approved.' : dialog === 'decline' ? 'Declined.' : dialog === 'return' ? 'Returned for changes.' : 'Booking cancelled.',
            ).then(() => setDialog(null))
          }
        />
      )}
      {dialog === 'reassign' && <ReassignDialog data={data} onClose={() => setDialog(null)} onDone={onDone} />}
    </section>
  );
}

function ReasonDialog({ kind, onClose, onSubmit }: { kind: 'approve' | 'decline' | 'return' | 'cancel'; onClose: () => void; onSubmit: (comment: string) => void }) {
  const [text, setText] = useState('');
  const required = kind !== 'approve';
  const copy = {
    approve: { title: 'Approve this hold', label: 'Comment (optional)', button: 'Approve' },
    decline: { title: 'Decline this hold', label: 'Reason (sent to the person who placed the hold)', button: 'Decline' },
    return: { title: 'Return for changes', label: 'What needs to change?', button: 'Return' },
    cancel: { title: 'Cancel this booking', label: 'Reason', button: 'Cancel booking' },
  }[kind];
  return (
    <Dialog
      open
      onClose={onClose}
      title={copy.title}
      footer={
        <>
          <button className="btn ghost" onClick={onClose}>Back</button>
          <button className={`btn ${kind === 'approve' ? 'primary' : kind === 'return' ? '' : 'danger'}`} disabled={required && !text.trim()} onClick={() => onSubmit(text.trim())}>
            {copy.button}
          </button>
        </>
      }
    >
      <Field label={copy.label}>
        <textarea className="textarea" rows={4} value={text} onChange={(e) => setText(e.target.value)} autoFocus />
      </Field>
    </Dialog>
  );
}

function ReassignDialog({ data, onClose, onDone }: { data: BookingResponse; onClose: () => void; onDone: () => void }) {
  const directory = useDirectory();
  const toast = useToast();
  const round = data.rounds[0];
  const pending = round?.tasks.filter((t) => t.status === 'pending') ?? [];
  const taken = new Set(round?.tasks.filter((t) => t.status !== 'reassigned' && t.status !== 'cancelled').map((t) => t.user_id));
  const [from, setFrom] = useState(pending[0]?.user_id.toString() ?? '');
  const [to, setTo] = useState('');
  const candidates = (directory.data ?? []).filter((u) => u.role !== 'coordinator' && !taken.has(u.id) && u.id !== round?.held_by);
  async function submit() {
    try {
      await api.post(`/bookings/${data.booking.id}/reassign`, { from_user_id: Number(from), to_user_id: Number(to) });
      toast('Approval reassigned.');
      onDone();
      onClose();
    } catch (e) {
      toast(errorText(e), 'error');
    }
  }
  return (
    <Dialog
      open
      onClose={onClose}
      title="Reassign an approval"
      description="Move a pending approval to another Manager or Admin. The person who placed the hold cannot approve it."
      footer={
        <>
          <button className="btn ghost" onClick={onClose}>Back</button>
          <button className="btn primary" disabled={!from || !to} onClick={submit}>Reassign</button>
        </>
      }
    >
      <div className="stack">
        <Field label="From">
          <select className="select" value={from} onChange={(e) => setFrom(e.target.value)}>
            {pending.map((t) => <option key={t.user_id} value={t.user_id}>{t.user_name}</option>)}
          </select>
        </Field>
        <Field label="To">
          <select className="select" value={to} onChange={(e) => setTo(e.target.value)}>
            <option value="">Choose…</option>
            {candidates.map((u) => <option key={u.id} value={u.id}>{u.name} · {ROLE_LABEL[u.role]}</option>)}
          </select>
        </Field>
      </div>
    </Dialog>
  );
}

// ---------------------------------------------------------------------------

const TASK_LABEL = { pending: 'Waiting', approved: 'Approved', declined: 'Declined', returned: 'Returned', cancelled: 'Not needed', reassigned: 'Reassigned' } as const;
const GROUP_LABEL = { managers: 'any Manager', admins: 'any Admin', users: 'named people' } as const;

function ApprovalsPanel({ data }: { data: BookingResponse; onDone: () => void }) {
  const { user } = useMe();
  if (!data.rounds.length) return null;
  return (
    <section className="panel">
      <div className="panel-head"><h3>Approvals</h3></div>
      <div className="panel-body">
        {data.rounds.map((r) => (
          <div key={r.id} className="round">
            <div className="round-head row between">
              <div>
                <b>Hold {r.round_no}</b> <span className="muted">· {fmtDateTime(r.opened_at, user.timezone)} by {r.held_by_name ?? 'unknown'}</span>
                <div className="small">
                  Rule: <b>{r.rule_name}</b>
                  {r.outcome_type === 'auto_decline'
                    ? ' → declined automatically'
                    : ` → ${r.required_approvals} approval${r.required_approvals === 1 ? '' : 's'} from ${GROUP_LABEL[r.approver_group ?? 'managers']}${r.priority ? `, ${PRIORITY_LABEL[r.priority].toLowerCase()} priority` : ''}`}
                </div>
              </div>
              <span className="tag">{r.status === 'open' ? `${r.approved_count}/${r.required_approvals} approved` : r.status}</span>
            </div>
            {r.tasks.map((t) => (
              <div key={t.id} className="approver row between">
                <span className="who row">
                  <Avatar id={t.user_id} name={t.user_name} small /> {t.user_name} <span className="muted small">{ROLE_LABEL[t.user_role]}</span>
                </span>
                <span className="small">
                  <span className={`tag ${t.status === 'approved' ? 'green' : t.status === 'declined' ? 'brick' : t.status === 'returned' ? 'ochre' : ''}`}>{TASK_LABEL[t.status]}</span>
                  {t.decided_at && <span className="muted"> {fmtRelative(t.decided_at)}</span>}
                  {t.comment && <div className="ink-2" style={{ maxWidth: 360 }}>“{t.comment}”</div>}
                </span>
              </div>
            ))}
          </div>
        ))}
      </div>
    </section>
  );
}

// ---------------------------------------------------------------------------

function DocText({ bookingId, docId }: { bookingId: number; docId: number }) {
  const [open, setOpen] = useState(false);
  const q = useQuery({
    queryKey: ['doc-text', docId],
    queryFn: () => api.get<{ text: string | null }>(`/bookings/${bookingId}/documents/${docId}/text`).then((r) => r.text),
    enabled: open,
  });
  return (
    <div style={{ marginTop: 6 }}>
      <button className="btn link small" onClick={() => setOpen((o) => !o)}>{open ? 'Hide text' : 'Show text read from PDF'}</button>
      {open && <pre className="code" style={{ maxHeight: 280, overflow: 'auto', whiteSpace: 'pre-wrap', fontSize: 11.5 }}>{q.isLoading ? '…' : q.data || '(no text)'}</pre>}
    </div>
  );
}

// ---------------------------------------------------------------------------

interface Comment {
  id: number;
  body: string;
  user_id: number;
  user_name: string;
  created_at: string;
}

function CommentsPanel({ bookingId }: { bookingId: number }) {
  const { user } = useMe();
  const toast = useToast();
  const qc = useQueryClient();
  const directory = useDirectory();
  const q = useQuery({ queryKey: ['booking-comments', bookingId], queryFn: () => api.get<{ comments: Comment[] }>(`/bookings/${bookingId}/comments`).then((r) => r.comments) });
  const [text, setText] = useState('');
  const [mentions, setMentions] = useState<Map<string, number>>(new Map());
  const [suggest, setSuggest] = useState<string | null>(null);
  const area = useRef<HTMLTextAreaElement>(null);
  const people = useMemo(() => (directory.data ?? []).filter((u) => u.id !== user.id), [directory.data, user.id]);
  const matches = suggest !== null ? people.filter((u) => u.name.toLowerCase().includes(suggest.toLowerCase())).slice(0, 6) : [];

  const onChange = (value: string) => {
    setText(value);
    const caret = area.current?.selectionStart ?? value.length;
    const m = /@([\w.-]*)$/.exec(value.slice(0, caret));
    setSuggest(m ? m[1]! : null);
  };
  const choose = (u: { id: number; name: string }) => {
    const caret = area.current?.selectionStart ?? text.length;
    const before = text.slice(0, caret).replace(/@([\w.-]*)$/, `@${u.name} `);
    setText(before + text.slice(caret));
    setMentions((m) => new Map(m).set(u.name, u.id));
    setSuggest(null);
    area.current?.focus();
  };
  async function post() {
    const ids = [...mentions.entries()].filter(([name]) => text.includes(`@${name}`)).map(([, id]) => id);
    try {
      await api.post(`/bookings/${bookingId}/comments`, { body: text.trim(), mentions: ids });
      setText('');
      setMentions(new Map());
      qc.invalidateQueries({ queryKey: ['booking-comments', bookingId] });
    } catch (e) {
      toast(errorText(e), 'error');
    }
  }
  const render = (body: string) => {
    const names = people.map((p) => p.name).concat(user.name).sort((a, b) => b.length - a.length);
    if (!names.length) return body;
    const re = new RegExp(`(@(?:${names.map((n) => n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')}))`, 'g');
    return body.split(re).map((part, i) => (part.startsWith('@') && names.includes(part.slice(1)) ? <span key={i} className="mention">{part}</span> : part));
  };

  return (
    <section className="panel">
      <div className="panel-head"><h3>Comments</h3></div>
      <div className="panel-body">
        {q.data?.length ? (
          q.data.map((c) => (
            <div key={c.id} className="comment">
              <div className="meta">
                <b className="ink-2">{c.user_name}</b> · {fmtDateTime(c.created_at, user.timezone)}
              </div>
              <div style={{ whiteSpace: 'pre-wrap' }}>{render(c.body)}</div>
            </div>
          ))
        ) : (
          <div className="small muted">No comments yet. Type @ to mention someone; they get an email and a notification.</div>
        )}
        <div style={{ position: 'relative', marginTop: 12 }}>
          <textarea
            ref={area}
            className="textarea"
            rows={2}
            placeholder="Add a comment… (@ to mention)"
            value={text}
            onChange={(e) => onChange(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') setSuggest(null);
              if (e.key === 'Enter' && matches.length && suggest !== null) {
                e.preventDefault();
                choose(matches[0]!);
              }
            }}
          />
          {matches.length > 0 && (
            <div className="suggest">
              {matches.map((u, i) => (
                <button key={u.id} type="button" className={i === 0 ? 'on' : ''} onMouseDown={(e) => { e.preventDefault(); choose(u); }}>
                  {u.name} <span className="muted small">{ROLE_LABEL[u.role]}</span>
                </button>
              ))}
            </div>
          )}
          <div className="row" style={{ marginTop: 8 }}>
            <button className="btn sm primary" disabled={!text.trim()} onClick={post}>Comment</button>
          </div>
        </div>
      </div>
    </section>
  );
}

// ---------------------------------------------------------------------------

function HistoryPanel({ bookingId }: { bookingId: number }) {
  const { user } = useMe();
  const q = useQuery({ queryKey: ['booking-history', bookingId], queryFn: () => api.get<{ events: AuditEvent[] }>(`/bookings/${bookingId}/history`).then((r) => r.events) });
  const [all, setAll] = useState(false);
  useEffect(() => setAll(false), [bookingId]);
  const events = q.data ?? [];
  const shown = all ? events : events.slice(0, 8);
  return (
    <section className="panel">
      <div className="panel-head"><h3>History</h3></div>
      <div className="panel-body">
        {!events.length ? (
          <div className="small muted">No history yet.</div>
        ) : (
          <ol className="timeline">
            {shown.map((e) => (
              <li key={e.id}>
                <div className="when small">{fmtDateTime(e.created_at, user.timezone)}</div>
                <div className="what">
                  <span className="mono small">{e.action}</span> <span className="by">by {e.actor_label}</span>
                </div>
                <ChangeList changes={typeof e.changes === 'string' ? JSON.parse(e.changes) : e.changes} />
              </li>
            ))}
          </ol>
        )}
        {events.length > 8 && !all && <button className="btn link small" onClick={() => setAll(true)}>Show all {events.length}</button>}
      </div>
    </section>
  );
}
