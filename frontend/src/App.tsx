import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import { Link, Navigate, NavLink, Route, Routes, useLocation } from 'react-router-dom';
import { Icon, type IconName } from './components/icons';
import { Avatar, useToast } from './components/ui';
import { api } from './lib/api';
import { AuthProvider, logout, useMe, useRole } from './lib/auth';
import { ROLE_LABEL } from './lib/format';
import { useDismiss, useRevealOnScroll, useScrolled, useScrollProgress } from './lib/motion';
import { useConnected, useSocketEvent } from './lib/socket';
import { AuditPage } from './pages/Audit';
import { BookingPage } from './pages/Booking';
import { BookingsPage } from './pages/Bookings';
import { CalendarPage } from './pages/Calendar';
import { ExportsPage } from './pages/Exports';
import { FailuresPage } from './pages/Failures';
import { LoginPage } from './pages/Login';
import { OrganisersPage } from './pages/Organisers';
import { OverviewPage } from './pages/Overview';
import { ReportsPage } from './pages/Reports';
import { RulesPage } from './pages/Rules';
import { SettingsPage } from './pages/Settings';
import { VenuesPage } from './pages/Venues';

export function App() {
  return (
    <Routes>
      <Route path="/login" element={<LoginPage />} />
      <Route
        path="*"
        element={
          <AuthProvider fallback={<Navigate to="/login" replace />}>
            <Shell />
          </AuthProvider>
        }
      />
    </Routes>
  );
}

export function Logo({ size = 34 }: { size?: number }) {
  return (
    <span className="brand-mark" style={{ width: size, height: size }}>
      <svg width={size * 0.6} height={size * 0.6} viewBox="0 0 24 24" fill="none" stroke="#fff" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
        <path d="M6 20V6.5c0-.7.8-1.1 1.4-.7L11 8.5" />
        <path d="M6 13h7.5a4 4 0 0 1 4 4v3" />
        <circle cx="16.5" cy="6.5" r="1.6" fill="#fff" stroke="none" />
      </svg>
    </span>
  );
}

const ORG_LINKS: { to: string; label: string; icon: IconName }[] = [
  { to: '/reports', label: 'Reports', icon: 'chart' },
  { to: '/venues', label: 'Venues & rooms', icon: 'building' },
  { to: '/rules', label: 'Approval rules', icon: 'sliders' },
  { to: '/audit', label: 'Audit history', icon: 'history' },
  { to: '/failures', label: 'Processing failures', icon: 'alert' },
  { to: '/settings', label: 'Settings & API', icon: 'settings' },
];

function Shell() {
  const { user, organisation } = useMe();
  const { isAdmin, isManager, canManage } = useRole();
  const qc = useQueryClient();
  const toast = useToast();
  const connected = useConnected();
  const location = useLocation();
  const scrolled = useScrolled(10);
  const showTop = useScrolled(600);
  const progress = useRef<HTMLDivElement>(null);
  const main = useRef<HTMLElement>(null);
  useScrollProgress(progress);
  useRevealOnScroll(main);
  // A new tab starts at the top; query-string changes (filters, paging) keep the position.
  useLayoutEffect(() => {
    window.scrollTo(0, 0);
  }, [location.pathname]);

  const waiting = useQuery({
    queryKey: ['bookings', 'waiting-count'],
    queryFn: () => api.get<{ total: number }>('/bookings?waiting_for_me=true&page_size=1').then((r) => r.total),
    enabled: isManager || isAdmin,
  });

  useSocketEvent('booking:changed', () => {
    qc.invalidateQueries({ queryKey: ['bookings'] });
    qc.invalidateQueries({ queryKey: ['calendar'] });
  });
  useSocketEvent('venues:changed', () => qc.invalidateQueries({ queryKey: ['venues'] }));
  useSocketEvent('org:settings_changed', () => qc.invalidateQueries({ queryKey: ['me'] }));
  useSocketEvent<{ id: number; status: string; rows?: number }>('export:updated', (e) => {
    qc.invalidateQueries({ queryKey: ['exports'] });
    if (e.status === 'done')
      toast(
        <>
          Your export is ready ({e.rows?.toLocaleString()} rows). <a href={`/api/reports/exports/${e.id}/download`}>Download CSV</a>
        </>,
      );
    if (e.status === 'failed') toast('An export failed. Try again from the Exports page.', 'error');
  });
  useSocketEvent<{ bookingId: number; by: string }>('mention', (e) => {
    toast(
      <>
        {e.by} mentioned you on <Link to={`/bookings/${e.bookingId}`}>booking #{e.bookingId}</Link>.
      </>,
    );
  });

  const links: { to: string; label: string; icon: IconName; end?: boolean; count?: number }[] = [
    { to: '/overview', label: 'Overview', icon: 'home' },
    { to: '/bookings', label: 'Bookings', icon: 'list', end: true },
    ...(isManager || isAdmin ? [{ to: '/approvals', label: 'Waiting for me', icon: 'inbox' as IconName, count: waiting.data }] : []),
    ...(canManage
      ? [
          { to: '/calendar', label: 'Calendar', icon: 'calendar' as IconName },
          { to: '/organisers', label: 'Organisers', icon: 'users' as IconName },
        ]
      : []),
    { to: '/exports', label: 'Exports', icon: 'download' },
  ];
  const inOrg = ORG_LINKS.some((l) => location.pathname.startsWith(l.to));

  return (
    <div className="shell">
      <div ref={progress} className="scroll-progress" aria-hidden />
      <header className={`topbar ${scrolled ? 'scrolled' : ''}`}>
        <div className="topbar-inner">
          <Link to="/overview" className="brand">
            <Logo />
            <span>
              <b>Heron Venues</b>
              <small>{organisation.name}</small>
            </span>
          </Link>

          <NavPills pathname={location.pathname}>
            {links.map((l) => (
              <NavLink key={l.to} to={l.to} end={l.end} className={({ isActive }) => `navpill ${isActive ? 'active' : ''}`}>
                <Icon name={l.icon} size={15} />
                {l.label}
                {l.count ? <span className="count">{l.count.toLocaleString()}</span> : null}
              </NavLink>
            ))}
            {isAdmin && <OrgMenu active={inOrg} />}
          </NavPills>

          <div className="top-right">
            <span className={`live ${connected ? '' : 'off'}`} title={connected ? 'Live updates connected' : 'Reconnecting…'}>
              <span className="live-dot" />
              <span>{connected ? 'Live' : 'Reconnecting'}</span>
            </span>
            <UserMenu onLogout={() => logout(qc)} name={user.name} id={user.id} role={ROLE_LABEL[user.role]} timezone={user.timezone} email={user.email} />
          </div>
        </div>
      </header>

      <main className="main" ref={main}>
        <Routes>
          <Route path="/" element={<Navigate to="/overview" replace />} />
          <Route path="/overview" element={<OverviewPage key="overview" />} />
          <Route path="/bookings" element={<BookingsPage key="bookings" />} />
          <Route path="/approvals" element={<BookingsPage key="approvals" waitingForMe />} />
          <Route path="/bookings/:id" element={<BookingPage />} />
          <Route path="/exports" element={<ExportsPage />} />
          <Route path="/settings" element={<SettingsPage />} />
          {canManage && (
            <>
              <Route path="/calendar" element={<CalendarPage />} />
              <Route path="/organisers" element={<OrganisersPage />} />
            </>
          )}
          {isAdmin && (
            <>
              <Route path="/reports" element={<ReportsPage />} />
              <Route path="/venues" element={<VenuesPage />} />
              <Route path="/rules" element={<RulesPage />} />
              <Route path="/audit" element={<AuditPage />} />
              <Route path="/failures" element={<FailuresPage />} />
            </>
          )}
          <Route
            path="*"
            element={
              <div className="page">
                <div className="empty">
                  <h3>Page not found</h3>
                  <Link to="/overview">Back to the overview</Link>
                </div>
              </div>
            }
          />
        </Routes>
      </main>

      <button className={`to-top ${showTop ? 'show' : ''}`} aria-label="Back to top" onClick={() => window.scrollTo({ top: 0, behavior: 'smooth' })}>
        <Icon name="arrowUp" size={18} strokeWidth={2.2} />
      </button>
    </div>
  );
}

/** Pill navigation with a white indicator that slides to the active item. */
function NavPills({ pathname, children }: { pathname: string; children: React.ReactNode }) {
  const wrap = useRef<HTMLElement>(null);
  const indicator = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    const place = () => {
      const w = wrap.current;
      const ind = indicator.current;
      if (!w || !ind) return;
      const active = w.querySelector<HTMLElement>('.navpill.active');
      if (!active) {
        ind.style.opacity = '0';
        return;
      }
      ind.style.opacity = '1';
      ind.style.width = `${active.offsetWidth}px`;
      ind.style.transform = `translateX(${active.offsetLeft}px)`;
      // Keep the active pill visible inside the pill strip only. scrollIntoView()
      // would also scroll the window, yanking the page back up on every render.
      const left = active.offsetLeft;
      const right = left + active.offsetWidth;
      if (left < w.scrollLeft) w.scrollLeft = left - 8;
      else if (right > w.scrollLeft + w.clientWidth) w.scrollLeft = right - w.clientWidth + 8;
    };
    place();
    const t = setTimeout(place, 50); // after fonts/counts settle
    window.addEventListener('resize', place);
    return () => {
      clearTimeout(t);
      window.removeEventListener('resize', place);
    };
  });
  return (
    <nav className="navpills" ref={wrap} aria-label="Main" data-path={pathname}>
      <span className="nav-indicator" ref={indicator} aria-hidden />
      {children}
    </nav>
  );
}

function OrgMenu({ active }: { active: boolean }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const close = useCallback(() => setOpen(false), []);
  useDismiss(ref, open, close);
  return (
    <div className="menu-wrap" ref={ref} style={{ position: 'static' }}>
      <button className={`navpill ${active ? 'active' : ''}`} aria-expanded={open} aria-haspopup="menu" onClick={() => setOpen((o) => !o)}>
        <Icon name="building" size={15} />
        Organisation
        <Icon name="chevron" size={14} className="chev" />
      </button>
      {open && (
        <div className="menu" role="menu" style={{ position: 'fixed', top: 'calc(var(--topbar-h) - 4px)', marginLeft: -40 }}>
          {ORG_LINKS.map((l) => (
            <NavLink key={l.to} to={l.to} className={({ isActive }) => (isActive ? 'active' : '')} onClick={close} role="menuitem">
              <Icon name={l.icon} /> {l.label}
            </NavLink>
          ))}
        </div>
      )}
    </div>
  );
}

function UserMenu({ name, id, role, timezone, email, onLogout }: { name: string; id: number; role: string; timezone: string; email: string; onLogout: () => void }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const close = useCallback(() => setOpen(false), []);
  useDismiss(ref, open, close);
  return (
    <div className="menu-wrap" ref={ref}>
      <button className="userchip" aria-expanded={open} aria-haspopup="menu" onClick={() => setOpen((o) => !o)}>
        <Avatar id={id} name={name} small />
        <span>
          <span className="who" style={{ display: 'block' }}>{name}</span>
          <span className="role">{role}</span>
        </span>
        <Icon name="chevron" size={14} />
      </button>
      {open && (
        <div className="menu right" role="menu">
          <div className="menu-head">
            <b>{name}</b>
            <div className="small muted">{email}</div>
            <div className="small muted">
              {role} · {timezone}
            </div>
          </div>
          <div className="menu-sep" />
          <Link to="/settings?tab=profile" onClick={close} role="menuitem">
            <Icon name="user" /> My profile & timezone
          </Link>
          <button className="item" onClick={onLogout} role="menuitem">
            <Icon name="logout" /> Sign out
          </button>
        </div>
      )}
    </div>
  );
}
