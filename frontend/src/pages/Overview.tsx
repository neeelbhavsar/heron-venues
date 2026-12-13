import { useQuery } from '@tanstack/react-query';
import { Link, useNavigate } from 'react-router-dom';
import { Icon, type IconName } from '../components/icons';
import { StatusPill } from '../components/ui';
import { api, qs } from '../lib/api';
import { useMe, useRole } from '../lib/auth';
import { addDays, EVENT_TYPE_LABEL, fmtRelative, todayIn } from '../lib/format';
import { useParallax } from '../lib/motion';
import type { BookingListItem } from '../lib/types';

type ListResp = { items: BookingListItem[]; total: number };
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

function greeting(timeZone: string) {
  const h = Number(new Intl.DateTimeFormat('en-GB', { hour: 'numeric', hourCycle: 'h23', timeZone }).format(new Date()));
  return h < 12 ? 'Good morning' : h < 18 ? 'Good afternoon' : 'Good evening';
}

function useCount(key: string, params: Record<string, unknown>, enabled = true) {
  return useQuery({
    queryKey: ['bookings', 'overview', key, params],
    queryFn: () => api.get<ListResp>(`/bookings${qs({ ...params, page_size: 1 })}`).then((r) => r.total),
    enabled,
  });
}

export function OverviewPage() {
  const { user, organisation } = useMe();
  const { isManager, isAdmin, canManage } = useRole();
  const nav = useNavigate();
  const today = todayIn(organisation.timezone);
  const weekEnd = addDays(today, 7);
  const blobA = useParallax<HTMLDivElement>(0.18);
  const blobB = useParallax<HTMLDivElement>(-0.1);

  const waiting = useCount('waiting', { waiting_for_me: 'true' }, isManager || isAdmin);
  const requested = useCount('requested', { status: 'requested' }, canManage);
  const held = useCount('held', { status: 'held' });
  const thisWeek = useCount('week', { status: 'held,confirmed', from: today, to: weekEnd });
  const failed = useCount('failed', { processing: 'failed' }, canManage);

  const agenda = useQuery({
    queryKey: ['bookings', 'overview', 'agenda', today],
    queryFn: () => api.get<ListResp>(`/bookings${qs({ status: 'held,confirmed', from: today, to: addDays(today, 14), sort: 'start_at', dir: 'asc', page_size: 8 })}`),
  });
  const recent = useQuery({
    queryKey: ['bookings', 'overview', 'recent'],
    queryFn: () => api.get<ListResp>(`/bookings${qs({ sort: 'updated_at', dir: 'desc', page_size: 7 })}`),
  });

  const stats: { label: string; value: number | undefined; icon: IconName; tint: string; fg: string; to: string; show: boolean }[] = [
    { label: 'Waiting for your approval', value: waiting.data, icon: 'inbox', tint: 'var(--accent-50)', fg: 'var(--accent)', to: '/approvals', show: isManager || isAdmin },
    { label: 'Requests to review', value: requested.data, icon: 'sparkle', tint: 'var(--info-50)', fg: 'var(--info)', to: '/bookings?status=requested', show: canManage },
    { label: 'Holds awaiting approval', value: held.data, icon: 'clock', tint: 'var(--warn-50)', fg: 'var(--warn)', to: '/bookings?status=held', show: true },
    { label: 'Events in the next 7 days', value: thisWeek.data, icon: 'calendar', tint: 'var(--brand-50)', fg: 'var(--brand)', to: `/bookings?status=held,confirmed&from=${today}&to=${weekEnd}&sort=start_at&dir=asc`, show: true },
  ];
  const shown = stats.filter((s) => s.show);

  return (
    <div className="page">
      <section className="hero">
        <div ref={blobA} className="blob" style={{ width: 320, height: 320, right: -60, top: -120, background: 'radial-gradient(circle, #ffd2bf, transparent 70%)' }} />
        <div ref={blobB} className="blob" style={{ width: 260, height: 260, right: 220, bottom: -160, background: 'radial-gradient(circle, #9ff0e3, transparent 70%)' }} />
        <div style={{ position: 'relative' }}>
          <div className="eyebrow" style={{ color: 'rgba(255,255,255,.7)' }}>{organisation.name}</div>
          <h1 style={{ marginTop: 8 }}>
            {greeting(user.timezone)}, {user.name.split(' ')[0]}
          </h1>
          <p>
            {isManager
              ? 'Here is what needs your decision. Approvals are checked against the rules your Admins set.'
              : 'Upload booking requests, hold rooms without clashes, and follow every approval as it happens.'}
          </p>
        </div>
        <div className="actions">
          {canManage && (
            <Link className="btn light" to="/bookings?upload=1">
              <Icon name="upload" /> Upload a request
            </Link>
          )}
          {(isManager || isAdmin) && (
            <Link className="btn glass" to="/approvals">
              <Icon name="inbox" /> Review approvals
            </Link>
          )}
          {canManage && (
            <Link className="btn glass" to="/calendar">
              <Icon name="calendar" /> Room calendar
            </Link>
          )}
        </div>
      </section>

      <div className={shown.length === 4 ? 'grid-4' : 'grid-3'} style={{ marginBottom: 22 }}>
        {shown.map((s) => (
          <Link key={s.label} to={s.to} className="panel stat panel-body" style={{ color: 'inherit', display: 'block' }}>
            <div className="stat-icon" style={{ background: s.tint, color: s.fg }}>
              <Icon name={s.icon} size={18} />
            </div>
            <div className="big">{s.value === undefined ? <span className="skeleton" style={{ display: 'inline-block', width: 60, height: 30 }} /> : s.value.toLocaleString()}</div>
            <div className="lab">{s.label}</div>
            <div className="delta row" style={{ gap: 4 }}>
              View <Icon name="arrowRight" size={13} />
            </div>
          </Link>
        ))}
      </div>

      {canManage && failed.data ? (
        <div className="callout brick" style={{ marginBottom: 22 }}>
          <div className="row between">
            <span>
              <b>{failed.data} request PDF{failed.data === 1 ? '' : 's'} could not be read.</b> Fill the values in by hand or try reading again.
            </span>
            <Link className="btn sm" to="/bookings?processing=failed">Show them</Link>
          </div>
        </div>
      ) : null}

      <div className="grid-2" style={{ gridTemplateColumns: '1.25fr 1fr', alignItems: 'start' }}>
        <section className="panel">
          <div className="panel-head">
            <div>
              <h2>Coming up</h2>
              <div className="small muted">Held and confirmed events in the next two weeks, in venue time</div>
            </div>
            <Link className="btn sm ghost" to={`/bookings?status=held,confirmed&from=${today}&sort=start_at&dir=asc`}>
              All <Icon name="arrowRight" size={13} />
            </Link>
          </div>
          {agenda.isLoading ? (
            <SkeletonRows />
          ) : !agenda.data?.items.length ? (
            <div className="empty"><h3>Nothing booked in the next two weeks</h3></div>
          ) : (
            <ul className="agenda">
              {agenda.data.items.map((b) => {
                const d = b.schedule.date!;
                const [y, m, day] = d.split('-').map(Number);
                const wd = WEEKDAYS[new Date(Date.UTC(y!, m! - 1, day!)).getUTCDay()];
                return (
                  <li key={b.id} onClick={() => nav(`/bookings/${b.id}`)} style={{ cursor: 'pointer' }}>
                    <div className="datebox">
                      <span>{wd}</span>
                      <b>{day}</b>
                      <span style={{ color: 'var(--text-3)' }}>{MONTHS[m! - 1]}</span>
                    </div>
                    <div style={{ minWidth: 0, flex: 1 }}>
                      <div style={{ fontWeight: 650, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{b.event_name ?? `Booking #${b.id}`}</div>
                      <div className="small muted">
                        <span className="num">{b.schedule.start_time}–{b.schedule.end_time}</span>
                        {b.schedule.ends_next_day && ' (+1)'} · {b.room?.name}, {b.venue?.name}
                        {b.event_type && ` · ${EVENT_TYPE_LABEL[b.event_type]}`}
                      </div>
                    </div>
                    <StatusPill status={b.status} />
                  </li>
                );
              })}
            </ul>
          )}
        </section>

        <section className="panel">
          <div className="panel-head">
            <div>
              <h2>Recently changed</h2>
              <div className="small muted">Updates arrive live from everyone in {organisation.name}</div>
            </div>
          </div>
          {recent.isLoading ? (
            <SkeletonRows />
          ) : (
            <ul className="agenda">
              {recent.data?.items.map((b) => (
                <li key={b.id} onClick={() => nav(`/bookings/${b.id}`)} style={{ cursor: 'pointer' }}>
                  <div style={{ minWidth: 0, flex: 1 }}>
                    <div style={{ fontWeight: 650, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{b.event_name ?? 'Reading request…'}</div>
                    <div className="small muted">
                      #{b.id} · {b.organiser_name ?? 'unknown organiser'} · {fmtRelative(b.updated_at)}
                    </div>
                  </div>
                  <StatusPill status={b.status} />
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>
    </div>
  );
}

function SkeletonRows() {
  return (
    <div className="panel-body stack-sm">
      {Array.from({ length: 5 }, (_, i) => (
        <div key={i} className="skeleton" style={{ height: 44, opacity: 1 - i * 0.15 }} />
      ))}
    </div>
  );
}
