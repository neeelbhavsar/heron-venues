import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { useEffect, useRef } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { Empty, Field, PageHead, Spinner } from '../components/ui';
import { api, qs } from '../lib/api';
import { useMe } from '../lib/auth';
import { addDays, fmtDate, mondayOf, STATUS_LABEL, todayIn, tzShort } from '../lib/format';
import type { Status } from '../lib/types';
import { useVenues } from './Bookings';

interface CalBooking {
  id: number;
  room_id: number;
  status: Status;
  event_name: string | null;
  expected_attendees: number | null;
  organiser_name: string | null;
  start: string;
  end: string;
  occupied_until: string;
  local: { start_date: string; start_time: string; end_date: string; end_time: string; until_date: string; until_time: string };
  duration_minutes: number;
  changeover_minutes: number;
}

interface CalResponse {
  venue: { id: number; name: string; city: string | null; timezone: string };
  rooms: { id: number; name: string; capacity: number }[];
  week: string;
  days: string[];
  bookings: CalBooking[];
}

const HOUR = 40; // px per hour
const minutes = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));

/** The part of [startDate startTime, endDate endTime) that falls on `day`, in minutes from midnight. */
function segment(day: string, sDate: string, sTime: string, eDate: string, eTime: string): [number, number] | null {
  if (day < sDate || day > eDate) return null;
  const from = day === sDate ? minutes(sTime) : 0;
  const to = day === eDate ? minutes(eTime) : 24 * 60;
  return to > from ? [from, to] : null;
}

export function CalendarPage() {
  const { organisation } = useMe();
  const venues = useVenues();
  const [params, setParams] = useSearchParams();
  const allRooms = (venues.data ?? []).flatMap((v) => v.rooms.map((r) => ({ ...r, venue: v })));
  const roomId = params.get('room') ?? (allRooms[0] ? String(allRooms[0].id) : '');
  const room = allRooms.find((r) => String(r.id) === roomId);
  const tz = room?.venue.timezone ?? organisation.timezone;
  const week = params.get('week') ?? mondayOf(todayIn(tz));
  const scroller = useRef<HTMLDivElement>(null);

  const q = useQuery({
    queryKey: ['calendar', roomId, week],
    queryFn: () => api.get<CalResponse>(`/venues/calendar${qs({ room_id: roomId, week })}`),
    enabled: !!roomId,
    placeholderData: keepPreviousData,
  });
  useEffect(() => {
    if (scroller.current) scroller.current.scrollTop = 7 * HOUR;
  }, [roomId]);

  const set = (k: string, v: string) => {
    const next = new URLSearchParams(params);
    next.set(k, v);
    setParams(next, { replace: true });
  };
  const today = todayIn(tz);
  const days = q.data?.days ?? Array.from({ length: 7 }, (_, i) => addDays(week, i));

  return (
    <div className="page">
      <PageHead title="Room calendar">
        Held and confirmed bookings for one room, in the venue's local time. The hatched block after each event is the changeover, when the room cannot be booked.
      </PageHead>
      <div className="filters row wrap" style={{ alignItems: 'flex-end', marginBottom: 16 }}>
        <Field label="Room">
          <select className="select" value={roomId} onChange={(e) => set('room', e.target.value)}>
            {(venues.data ?? []).map((v) => (
              <optgroup key={v.id} label={`${v.name} · ${v.city ?? ''} (${v.timezone})`}>
                {v.rooms.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.name} · seats {r.capacity}
                  </option>
                ))}
              </optgroup>
            ))}
          </select>
        </Field>
        <div className="row" style={{ marginBottom: 2 }}>
          <button className="btn" onClick={() => set('week', addDays(week, -7))}>← Previous</button>
          <button className="btn" onClick={() => set('week', mondayOf(todayIn(tz)))}>This week</button>
          <button className="btn" onClick={() => set('week', addDays(week, 7))}>Next →</button>
          <input className="input" type="date" value={week} onChange={(e) => e.target.value && set('week', mondayOf(e.target.value))} aria-label="Go to week" />
        </div>
        <div className="cal-legend" style={{ marginLeft: 'auto', marginBottom: 6 }}>
          <span><i style={{ background: 'var(--brand)' }} />Confirmed</span>
          <span><i style={{ background: '#e88a2a' }} />Held</span>
          <span><i style={{ background: '#8797a6' }} />Completed</span>
          <span><i style={{ background: 'repeating-linear-gradient(45deg, var(--surface-3), var(--surface-3) 3px, #fff 3px, #fff 6px)' }} />Changeover</span>
        </div>
      </div>

      {!roomId ? (
        <Empty title="No rooms yet">An Admin can add venues and rooms.</Empty>
      ) : (
        <>
          <div className="row between small muted" style={{ marginBottom: 8 }}>
            <span>
              {room?.venue.name} · {room?.name} · week of {fmtDate(week)} · times in {tz} ({tzShort(tz, `${week}T12:00:00Z`)})
            </span>
            {q.isFetching && <Spinner />}
          </div>
          <div ref={scroller} className="cal-scroll" style={{ maxHeight: 'calc(100vh - 240px)' }}>
            <div className="cal">
              <div className="cal-head" />
              {days.map((d) => (
                <div key={d} className={`cal-head ${d === today ? 'today' : ''}`}>
                  {fmtDate(d, true).replace(/ \d{4}$/, '')}
                </div>
              ))}
              <div className="cal-hours" style={{ height: 24 * HOUR }}>
                {Array.from({ length: 23 }, (_, h) => (
                  <span key={h} style={{ top: (h + 1) * HOUR }}>{String(h + 1).padStart(2, '0')}:00</span>
                ))}
              </div>
              {days.map((d) => (
                <div key={d} className="cal-day" style={{ height: 24 * HOUR }}>
                  {(q.data?.bookings ?? []).map((b) => {
                    const ev = segment(d, b.local.start_date, b.local.start_time, b.local.end_date, b.local.end_time);
                    const co = segment(d, b.local.end_date, b.local.end_time, b.local.until_date, b.local.until_time);
                    const first = d === b.local.start_date;
                    return (
                      <div key={b.id}>
                        {ev && (
                          <Link
                            to={`/bookings/${b.id}`}
                            className={`cal-ev ${b.status}`}
                            style={{ top: (ev[0] / 60) * HOUR, height: Math.max(18, ((ev[1] - ev[0]) / 60) * HOUR - 1) }}
                            title={`${b.event_name ?? 'Booking'} · ${STATUS_LABEL[b.status]}\n${b.local.start_date} ${b.local.start_time} – ${b.local.end_date} ${b.local.end_time}\nRoom free again at ${b.local.until_time}`}
                          >
                            <b>{first ? '' : '↳ '}{b.event_name ?? `#${b.id}`}</b>
                            {first ? `${b.local.start_time}–${b.local.end_time}` : `until ${b.local.end_time}`}
                            {b.status === 'held' && ' · held'}
                          </Link>
                        )}
                        {co && <div className="cal-co" style={{ top: (co[0] / 60) * HOUR, height: ((co[1] - co[0]) / 60) * HOUR }} title={`Changeover until ${b.local.until_time}`} />}
                      </div>
                    );
                  })}
                </div>
              ))}
            </div>
          </div>
          <p className="small muted" style={{ marginTop: 8 }}>
            On nights when the clocks change, events are drawn by the time shown on the venue's clocks.
          </p>
        </>
      )}
    </div>
  );
}
