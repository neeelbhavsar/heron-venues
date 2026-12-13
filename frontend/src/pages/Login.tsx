import { useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import { Logo } from '../App';
import { Icon } from '../components/icons';
import { Field } from '../components/ui';
import { api, ApiError } from '../lib/api';

const DEMO = [
  { email: 'coordinator@harbourlight.example', label: 'Coordinator', org: 'Harbourlight · London' },
  { email: 'manager@harbourlight.example', label: 'Manager', org: 'Harbourlight · Berlin' },
  { email: 'manager2@harbourlight.example', label: 'Manager', org: 'Harbourlight · London' },
  { email: 'admin@harbourlight.example', label: 'Admin', org: 'Harbourlight · Berlin' },
  { email: 'admin2@harbourlight.example', label: 'Admin', org: 'Harbourlight · Kolkata' },
  { email: 'admin@cedarstone.example', label: 'Admin', org: 'Cedar & Stone · Sydney' },
];

export function LoginPage() {
  const nav = useNavigate();
  const qc = useQueryClient();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api.post('/auth/login', { email, password });
      await qc.invalidateQueries({ queryKey: ['me'] });
      nav('/overview', { replace: true });
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not sign in.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="login">
      <div className="login-form">
        <div className="wordmark" style={{ marginBottom: 48 }}>
          <Logo size={36} />
          <b>Heron Venues</b>
        </div>
        <form onSubmit={submit} className="stack">
          <div>
            <h1>Welcome back</h1>
            <p className="ink-2" style={{ margin: '8px 0 10px' }}>
              Sign in to manage rooms, holds and approvals.
            </p>
          </div>
          <Field label="Work email">
            <input className="input" type="email" autoComplete="username" value={email} onChange={(e) => setEmail(e.target.value)} required autoFocus placeholder="you@company.com" />
          </Field>
          <Field label="Password">
            <input className="input" type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} required />
          </Field>
          {error && <div className="callout brick">{error}</div>}
          <button className="btn primary" style={{ width: '100%', height: 44, fontSize: 14.5 }} disabled={busy}>
            {busy ? 'Signing in…' : <>Sign in <Icon name="arrowRight" /></>}
          </button>
        </form>
        <div className="demo-accounts">
          <div className="eyebrow" style={{ marginBottom: 10 }}>
            Demo accounts · password <span className="mono" style={{ textTransform: 'none', letterSpacing: 0 }}>Heron-demo-2026</span>
          </div>
          {DEMO.map((d) => (
            <button
              key={d.email}
              type="button"
              onClick={() => {
                setEmail(d.email);
                setPassword('Heron-demo-2026');
              }}
            >
              <span>
                <b>{d.label}</b> <span className="muted">· {d.org}</span>
              </span>
              <span className="mono muted">{d.email.split('@')[0]}</span>
            </button>
          ))}
        </div>
      </div>
      <aside className="login-art" aria-hidden>
        <div className="orb" style={{ width: 420, height: 420, right: -120, top: -100, background: '#ffb592' }} />
        <div className="orb" style={{ width: 360, height: 360, left: -80, top: '35%', background: '#5ee0cf', animationDelay: '-5s' }} />
        <div className="float-card" style={{ top: '12%', left: '12%' }}>
          <span className="small" style={{ opacity: 0.8 }}>Sat 14 Nov · 19:00 – 01:00</span>
          <b>Becker-Hart wedding</b>
          <span className="small" style={{ opacity: 0.8 }}>River Room · confirmed</span>
        </div>
        <div className="float-card" style={{ top: '30%', right: '10%', animationDelay: '-3s' }}>
          <b>2 of 2 approvals</b>
          <span className="small" style={{ opacity: 0.8 }}>Large events rule · high priority</span>
        </div>
        <div className="float-card" style={{ top: '48%', left: '22%', animationDelay: '-6s' }}>
          <b>Room free again 17:30</b>
          <span className="small" style={{ opacity: 0.8 }}>30 min changeover included</span>
        </div>
        <div className="eyebrow">Venue booking, done properly</div>
        <blockquote>Every room, every changeover, every approval — in the venue's own time.</blockquote>
        <div style={{ position: 'relative', fontSize: 14, opacity: 0.85, maxWidth: '46ch' }}>
          Upload a request PDF and Heron reads it, checks the room is free, routes it to the right approvers and confirms with the organiser.
        </div>
      </aside>
    </div>
  );
}
