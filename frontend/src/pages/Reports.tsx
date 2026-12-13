import { useQuery } from '@tanstack/react-query';
import { useSearchParams } from 'react-router-dom';
import { Field, PageHead, Spinner } from '../components/ui';
import { api, qs } from '../lib/api';
import { EVENT_TYPE_LABEL, EVENT_TYPES, fmtDate, fmtMonth } from '../lib/format';
import { useVenues } from './Bookings';

interface BookedHours {
  from: string;
  to: string;
  months: string[];
  rooms: { room_id: number; room: string; venue: string; months: Record<string, number>; bookings: number; total_hours: number }[];
  totals: Record<string, number>;
}
interface EventTypes {
  months: string[];
  by_month: Record<string, Record<string, number>>;
  totals: Record<string, number>;
}
interface TimeToConfirm {
  count: number;
  average_days: number | null;
  min_days: number | null;
  max_days: number | null;
  months: { month: string; count: number; average_days: number | null }[];
}

const TYPE_COLOURS: Record<string, string> = {
  conference: '#0e7c74',
  wedding: '#f06a3b',
  concert: '#6d4fe0',
  corporate_dinner: '#3567d6',
  exhibition: '#e0a21a',
  other: '#94a3b1',
  unknown: '#cfc8b8',
};

const hrs = (n: number | undefined) => (n ? n.toLocaleString(undefined, { maximumFractionDigits: 1 }) : '');

export function ReportsPage() {
  const [params, setParams] = useSearchParams();
  const venues = useVenues();
  const range = { from: params.get('from') ?? '', to: params.get('to') ?? '', venue: params.get('venue') ?? '' };
  const set = (k: string, v: string) => {
    const next = new URLSearchParams(params);
    if (v) next.set(k, v);
    else next.delete(k);
    setParams(next, { replace: true });
  };
  const hours = useQuery({ queryKey: ['report', 'hours', range], queryFn: () => api.get<BookedHours>(`/reports/booked-hours${qs(range)}`) });
  const types = useQuery({ queryKey: ['report', 'types', range], queryFn: () => api.get<EventTypes>(`/reports/event-types${qs(range)}`) });
  const ttc = useQuery({ queryKey: ['report', 'ttc', range], queryFn: () => api.get<TimeToConfirm>(`/reports/time-to-confirm${qs(range)}`) });
  const months = hours.data?.months ?? [];
  const maxType = Math.max(1, ...Object.values(types.data?.by_month ?? {}).map((m) => Object.values(m).reduce((s, n) => s + n, 0)));
  const maxTtc = Math.max(1, ...(ttc.data?.months ?? []).map((m) => m.average_days ?? 0));

  return (
    <div className="page">
      <PageHead title="Reports">
        Booked hours count Confirmed and Completed bookings by their real length, so a night when the clocks change counts an hour more or less. Each booking falls in the
        month of its event date, in the venue's calendar.
      </PageHead>
      <div className="filters row wrap" style={{ alignItems: 'flex-end', marginBottom: 16 }}>
        <Field label="From" className="date"><input className="input" type="date" value={range.from} onChange={(e) => set('from', e.target.value)} /></Field>
        <Field label="To" className="date"><input className="input" type="date" value={range.to} onChange={(e) => set('to', e.target.value)} /></Field>
        <Field label="Venue">
          <select className="select" value={range.venue} onChange={(e) => set('venue', e.target.value)}>
            <option value="">All venues</option>
            {venues.data?.map((v) => <option key={v.id} value={v.id}>{v.name}</option>)}
          </select>
        </Field>
        {hours.data && <span className="small muted" style={{ marginBottom: 8 }}>{fmtDate(hours.data.from)} – {fmtDate(hours.data.to)}</span>}
      </div>

      <div className="grid-3" style={{ marginBottom: 16 }}>
        <div className="panel stat panel-body">
          <div className="big num">{ttc.data?.average_days ?? '-'}</div>
          <div className="lab">average days from request to confirmed</div>
        </div>
        <div className="panel stat panel-body">
          <div className="big num">{ttc.data?.count.toLocaleString() ?? '-'}</div>
          <div className="lab">bookings confirmed in this range</div>
        </div>
        <div className="panel stat panel-body">
          <div className="big num">{hours.data ? hrs(Object.values(hours.data.totals).reduce((s, n) => s + n, 0)) || '0' : '-'}</div>
          <div className="lab">hours booked (confirmed + completed)</div>
        </div>
      </div>

      <section className="panel">
        <div className="panel-head"><h2>Booked hours per room per month</h2></div>
        {hours.isLoading ? (
          <div className="empty"><Spinner /></div>
        ) : (
          <div className="xscroll">
            <table className="ledger">
              <thead>
                <tr>
                  <th>Room</th>
                  {months.map((m) => <th key={m} className="r">{fmtMonth(m)}</th>)}
                  <th className="r">Total</th>
                </tr>
              </thead>
              <tbody>
                {hours.data?.rooms.map((r) => (
                  <tr key={r.room_id}>
                    <td className="title-cell">{r.room}<div className="sub">{r.venue}</div></td>
                    {months.map((m) => <td key={m} className="r num">{hrs(r.months[m])}</td>)}
                    <td className="r num"><b>{hrs(r.total_hours)}</b></td>
                  </tr>
                ))}
                <tr>
                  <td><b>All rooms</b></td>
                  {months.map((m) => <td key={m} className="r num"><b>{hrs(hours.data?.totals[m])}</b></td>)}
                  <td className="r num"><b>{hrs(Object.values(hours.data?.totals ?? {}).reduce((s, n) => s + n, 0))}</b></td>
                </tr>
              </tbody>
            </table>
          </div>
        )}
      </section>

      <div className="grid-2" style={{ marginTop: 16 }}>
        <section className="panel">
          <div className="panel-head"><h2>Bookings by event type</h2></div>
          <div className="panel-body">
            <div className="cal-legend" style={{ flexWrap: 'wrap', marginBottom: 12 }}>
              {[...EVENT_TYPES, 'unknown'].map((t) => (
                <span key={t}><i style={{ background: TYPE_COLOURS[t] }} />{EVENT_TYPE_LABEL[t as keyof typeof EVENT_TYPE_LABEL] ?? 'Not set'} {types.data?.totals[t] ? `(${types.data.totals[t]})` : ''}</span>
              ))}
            </div>
            {(types.data?.months ?? []).map((m) => {
              const row = types.data!.by_month[m] ?? {};
              const total = Object.values(row).reduce((s, n) => s + n, 0);
              return (
                <div key={m} className="row" style={{ marginBottom: 6, alignItems: 'center' }}>
                  <span className="small num" style={{ width: 54 }}>{fmtMonth(m)}</span>
                  <div style={{ flex: 1, display: 'flex', height: 16, background: 'var(--surface-3)', borderRadius: 999, overflow: 'hidden' }}>
                    {Object.entries(row).map(([t, n]) => (
                      <div key={t} title={`${EVENT_TYPE_LABEL[t as keyof typeof EVENT_TYPE_LABEL] ?? 'Not set'}: ${n}`} style={{ width: `${(n / maxType) * 100}%`, background: TYPE_COLOURS[t] ?? '#ccc' }} />
                    ))}
                  </div>
                  <span className="small num" style={{ width: 56, textAlign: 'right' }}>{total.toLocaleString()}</span>
                </div>
              );
            })}
          </div>
        </section>
        <section className="panel">
          <div className="panel-head"><h2>Days from request to confirmed</h2></div>
          <div className="panel-body">
            {ttc.data && (
              <div className="small muted" style={{ marginBottom: 12 }}>
                Fastest {ttc.data.min_days ?? '-'} days · slowest {ttc.data.max_days ?? '-'} days · by month of confirmation
              </div>
            )}
            {(ttc.data?.months ?? []).map((m) => (
              <div key={m.month} className="hbar row" style={{ marginBottom: 6, alignItems: 'center' }}>
                <span className="small num" style={{ width: 54 }}>{fmtMonth(m.month)}</span>
                <div className="track" style={{ flex: 1 }}><div className="fill" style={{ width: `${((m.average_days ?? 0) / maxTtc) * 100}%` }} /></div>
                <span className="small num" style={{ width: 110, textAlign: 'right' }}>{m.average_days} d · {m.count}</span>
              </div>
            ))}
            {!ttc.data?.months.length && <div className="small muted">No bookings were confirmed in this range.</div>}
          </div>
        </section>
      </div>
    </div>
  );
}
