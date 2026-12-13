import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, ApiError } from '../lib/api';
import { useDirectory } from '../lib/auth';
import { EVENT_TYPE_LABEL, EVENT_TYPES, fmtDate, fmtDuration, PRIORITY_LABEL, STATUS_LABEL } from '../lib/format';
import type { Condition, Operator, Priority, Rule, RuleField, Status } from '../lib/types';
import { useVenues } from './Bookings';
import { Dialog, Empty, Field, PageHead, Spinner, StatusPill, useDebounced, useToast } from '../components/ui';

const FIELD_LABEL: Record<RuleField, string> = {
  expected_attendees: 'Attendees',
  event_type: 'Event type',
  room_id: 'Room',
  duration_hours: 'Duration (real hours)',
};
const OP_LABEL: Record<Operator, string> = { eq: 'equals', neq: 'does not equal', gt: 'is greater than', lt: 'is less than', in: 'is one of' };
const OPS: Record<RuleField, Operator[]> = {
  expected_attendees: ['gt', 'lt', 'eq', 'neq', 'in'],
  duration_hours: ['gt', 'lt', 'eq', 'neq'],
  event_type: ['eq', 'neq', 'in'],
  room_id: ['eq', 'neq', 'in'],
};

type RoomOpt = { id: number; name: string; venue: string };
function useRooms(): RoomOpt[] {
  const v = useVenues();
  return (v.data ?? []).flatMap((x) => x.rooms.map((r) => ({ id: r.id, name: r.name, venue: x.name })));
}

function describeValue(c: Condition, rooms: RoomOpt[]): string {
  const one = (v: unknown) =>
    c.field === 'event_type' ? EVENT_TYPE_LABEL[v as keyof typeof EVENT_TYPE_LABEL] ?? String(v)
    : c.field === 'room_id' ? rooms.find((x) => x.id === v)?.name ?? `#${v}`
    : c.field === 'duration_hours' ? `${v} h`
    : String(v);
  return Array.isArray(c.value) ? c.value.map(one).join(', ') : one(c.value);
}

const GROUP_TEXT = { managers: 'Managers', admins: 'Admins', users: 'named people' } as const;

export function RulesPage() {
  const qc = useQueryClient();
  const toast = useToast();
  const rooms = useRooms();
  const rules = useQuery({ queryKey: ['rules'], queryFn: () => api.get<{ rules: Rule[] }>('/rules').then((r) => r.rules) });
  const [editing, setEditing] = useState<Rule | 'new' | null>(null);
  const [order, setOrder] = useState<Rule[]>([]);
  const [dragId, setDragId] = useState<number | null>(null);
  const [overId, setOverId] = useState<number | null>(null);

  useEffect(() => {
    if (rules.data) setOrder(rules.data);
  }, [rules.data]);

  const reload = () => qc.invalidateQueries({ queryKey: ['rules'] });
  const fail = (err: unknown) => toast(err instanceof ApiError ? err.message : 'Something went wrong', 'error');

  async function saveOrder(next: Rule[]) {
    setOrder(next);
    try {
      await api.post('/rules/reorder', { ids: next.map((r) => r.id) });
      reload();
    } catch (err) {
      fail(err);
      reload();
    }
  }
  function move(id: number, delta: number) {
    const i = order.findIndex((r) => r.id === id);
    const j = i + delta;
    if (j < 0 || j >= order.length) return;
    const next = [...order];
    [next[i], next[j]] = [next[j]!, next[i]!];
    saveOrder(next);
  }
  function drop(targetId: number) {
    if (dragId === null || dragId === targetId) return;
    const next = order.filter((r) => r.id !== dragId);
    const idx = next.findIndex((r) => r.id === targetId);
    next.splice(idx, 0, order.find((r) => r.id === dragId)!);
    setDragId(null);
    setOverId(null);
    saveOrder(next);
  }

  return (
    <div className="page">
      <PageHead title="Approval rules" actions={<button className="btn primary" onClick={() => setEditing('new')}>New rule</button>}>
        Checked in order when a hold is placed; the first enabled rule that matches decides. If none match, the booking needs one approval from any Manager at Normal priority. The person who placed the hold never counts as an approver.
      </PageHead>
      <section className="panel">
        {rules.isLoading ? (
          <div className="empty"><Spinner /></div>
        ) : !order.length ? (
          <Empty title="No rules yet">Every hold will need one Manager's approval until you add rules.</Empty>
        ) : (
          <table className="ledger">
            <thead>
              <tr>
                <th style={{ width: 70 }}>Order</th>
                <th>Rule</th>
                <th>When</th>
                <th>Then</th>
                <th className="r">Decided</th>
                <th style={{ width: 210 }} />
              </tr>
            </thead>
            <tbody>
              {order.map((r, i) => (
                <tr
                  key={r.id}
                  className={`rule-row ${dragId === r.id ? 'dragging' : ''} ${overId === r.id && dragId !== r.id ? 'drop-target' : ''}`}
                  draggable
                  onDragStart={() => setDragId(r.id)}
                  onDragEnd={() => { setDragId(null); setOverId(null); }}
                  onDragOver={(e) => { e.preventDefault(); setOverId(r.id); }}
                  onDrop={() => drop(r.id)}
                  style={{ opacity: r.enabled ? 1 : 0.55 }}
                >
                  <td>
                    <span className="drag-handle" title="Drag to reorder">⋮⋮</span>
                    <span className="num">{i + 1}</span>
                  </td>
                  <td className="title-cell">
                    <b style={{ fontWeight: 500 }}>{r.name}</b>
                    {!r.enabled && <div className="sub">Turned off</div>}
                  </td>
                  <td className="small ink-2" style={{ maxWidth: 340 }}>
                    {r.conditions.length === 0
                      ? 'Every booking'
                      : r.conditions.map((c, k) => (
                          <div key={k}>
                            {k > 0 && <span className="tag" style={{ marginRight: 6, height: 17 }}>{r.combinator.toUpperCase()}</span>}
                            {FIELD_LABEL[c.field]} {OP_LABEL[c.op]} <b style={{ fontWeight: 500, color: 'var(--text)' }}>{describeValue(c, rooms)}</b>
                          </div>
                        ))}
                  </td>
                  <td className="small">
                    {r.outcome_type === 'auto_decline' ? (
                      <><span className="tag brick">Decline automatically</span><div className="muted" style={{ marginTop: 4 }}>{r.decline_reason}</div></>
                    ) : (
                      <>
                        {r.required_approvals} approval{r.required_approvals! > 1 ? 's' : ''} from {r.approver_group === 'users' ? `${r.approver_user_ids?.length} named people` : GROUP_TEXT[r.approver_group ?? 'managers']}
                        <div className="muted">{PRIORITY_LABEL[r.priority!]} priority</div>
                      </>
                    )}
                  </td>
                  <td className="r num">{r.decided_count}</td>
                  <td className="r">
                    <div className="row" style={{ justifyContent: 'flex-end', gap: 4 }}>
                      <button className="btn sm ghost" aria-label="Move up" disabled={i === 0} onClick={() => move(r.id, -1)}>↑</button>
                      <button className="btn sm ghost" aria-label="Move down" disabled={i === order.length - 1} onClick={() => move(r.id, 1)}>↓</button>
                      <button className="btn sm ghost" onClick={() => api.patch(`/rules/${r.id}/enabled`, { enabled: !r.enabled }).then(reload, fail)}>{r.enabled ? 'Turn off' : 'Turn on'}</button>
                      <button className="btn sm" onClick={() => setEditing(r)}>Edit</button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>
      <p className="small muted" style={{ marginTop: 12 }}>
        Changes to rules are recorded in the <Link to="/audit?entity_type=approval_rule">audit history</Link>. Bookings already on hold keep the approvals they were given.
      </p>
      {editing && <RuleEditor key={editing === 'new' ? 'new' : editing.id} rule={editing === 'new' ? null : editing} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); reload(); }} />}
    </div>
  );
}

interface Draft {
  name: string;
  enabled: boolean;
  combinator: 'and' | 'or';
  conditions: Condition[];
  outcome_type: 'require_approval' | 'auto_decline';
  required_approvals: number;
  approver_group: 'managers' | 'admins' | 'users';
  approver_user_ids: number[];
  priority: Priority;
  decline_reason: string;
}

function RuleEditor({ rule, onClose, onSaved }: { rule: Rule | null; onClose: () => void; onSaved: () => void }) {
  const toast = useToast();
  const directory = useDirectory();
  const rooms = useRooms();
  const [d, setD] = useState<Draft>(() => ({
    name: rule?.name ?? '',
    enabled: rule?.enabled ?? true,
    combinator: rule?.combinator ?? 'and',
    conditions: rule?.conditions ?? [{ field: 'expected_attendees', op: 'gt', value: 200 }],
    outcome_type: rule?.outcome_type ?? 'require_approval',
    required_approvals: rule?.required_approvals ?? 1,
    approver_group: rule?.approver_group ?? 'managers',
    approver_user_ids: rule?.approver_user_ids ?? [],
    priority: rule?.priority ?? 'normal',
    decline_reason: rule?.decline_reason ?? '',
  }));
  const [error, setError] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const set = <K extends keyof Draft>(k: K, v: Draft[K]) => setD((s) => ({ ...s, [k]: v }));
  const setCond = (i: number, c: Partial<Condition>) => set('conditions', d.conditions.map((x, k) => (k === i ? { ...x, ...c } : x)));

  const previewKey = useDebounced(JSON.stringify({ combinator: d.combinator, conditions: d.conditions }), 400);
  const preview = useQuery({
    queryKey: ['rule-preview', previewKey],
    queryFn: () => api.post<{ total: number; sample: { id: number; event_name: string | null; status: Status; event_date: string | null; room_name: string | null; expected_attendees: number | null; duration_minutes: number | null }[]; by_status: { status: Status; count: number }[] }>('/rules/preview', JSON.parse(previewKey)),
    retry: false,
  });

  async function save() {
    setError(null);
    const body = {
      ...d,
      decline_reason: d.outcome_type === 'auto_decline' ? d.decline_reason : null,
      approver_user_ids: d.approver_group === 'users' ? d.approver_user_ids : null,
    };
    try {
      if (rule) await api.put(`/rules/${rule.id}`, { ...body, version: rule.version });
      else await api.post('/rules', body);
      toast(rule ? 'Rule saved' : 'Rule added at the end of the list');
      onSaved();
    } catch (err) {
      setError(err instanceof ApiError ? (err.isStale ? 'Another Admin changed this rule. Close and reopen it to see their changes.' : err.message) : 'Could not save');
    }
  }
  async function remove() {
    try {
      await api.del(`/rules/${rule!.id}`);
      toast('Rule deleted');
      onSaved();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not delete');
    }
  }

  const approvers = directory.data?.filter((u) => u.role !== 'coordinator') ?? [];

  return (
    <Dialog
      open
      wide
      onClose={onClose}
      title={rule ? 'Edit rule' : 'New approval rule'}
      footer={
        <>
          {rule && (confirmDelete ? (
            <><span className="small" style={{ marginRight: 'auto' }}>Delete this rule? Bookings it decided keep its name.</span><button className="btn danger" onClick={remove}>Delete</button></>
          ) : (
            <button className="btn ghost" style={{ marginRight: 'auto', color: 'var(--danger)' }} onClick={() => setConfirmDelete(true)}>Delete rule</button>
          ))}
          <button className="btn ghost" onClick={onClose}>Cancel</button>
          <button className="btn primary" onClick={save} disabled={!d.name.trim()}>Save rule</button>
        </>
      }
    >
      <div className="grid-2" style={{ gridTemplateColumns: '1.35fr 1fr', alignItems: 'start' }}>
        <div className="stack">
          <Field label="Name"><input className="input" value={d.name} onChange={(e) => set('name', e.target.value)} maxLength={200} placeholder="e.g. Weddings need an Admin" autoFocus /></Field>

          <div>
            <div className="row between" style={{ marginBottom: 8 }}>
              <span className="eyebrow">When</span>
              <div className="row small">
                Match
                <select className="select" style={{ width: 'auto', height: 28 }} value={d.combinator} onChange={(e) => set('combinator', e.target.value as 'and' | 'or')}>
                  <option value="and">all conditions (AND)</option>
                  <option value="or">any condition (OR)</option>
                </select>
              </div>
            </div>
            <div className="stack-sm">
              {d.conditions.map((c, i) => (
                <div key={i} className="cond-row">
                  <select className="select" value={c.field} onChange={(e) => {
                    const field = e.target.value as RuleField;
                    setCond(i, { field, op: OPS[field][0], value: field === 'event_type' ? 'conference' : field === 'room_id' ? (rooms[0]?.id ?? 1) : 0 });
                  }}>
                    {(Object.keys(FIELD_LABEL) as RuleField[]).map((f) => <option key={f} value={f}>{FIELD_LABEL[f]}</option>)}
                  </select>
                  <select className="select" value={c.op} onChange={(e) => {
                    const op = e.target.value as Operator;
                    const v = op === 'in' ? (Array.isArray(c.value) ? c.value : [c.value as string | number]) : Array.isArray(c.value) ? c.value[0] ?? '' : c.value;
                    setCond(i, { op, value: v as Condition['value'] });
                  }}>
                    {OPS[c.field].map((o) => <option key={o} value={o}>{OP_LABEL[o]}</option>)}
                  </select>
                  <ValueInput c={c} onChange={(value) => setCond(i, { value })} rooms={rooms} />
                  <button className="btn ghost sm" aria-label="Remove condition" onClick={() => set('conditions', d.conditions.filter((_, k) => k !== i))}>×</button>
                </div>
              ))}
              <button className="btn sm" onClick={() => set('conditions', [...d.conditions, { field: 'event_type', op: 'eq', value: 'conference' }])}>Add condition</button>
              {!d.conditions.length && <div className="small muted">No conditions: this rule matches every booking.</div>}
            </div>
          </div>

          <div>
            <span className="eyebrow">Then</span>
            <div className="row" style={{ margin: '8px 0 12px' }}>
              <label className="check"><input type="radio" checked={d.outcome_type === 'require_approval'} onChange={() => set('outcome_type', 'require_approval')} /> Require approval</label>
              <label className="check"><input type="radio" checked={d.outcome_type === 'auto_decline'} onChange={() => set('outcome_type', 'auto_decline')} /> Decline automatically</label>
            </div>
            {d.outcome_type === 'require_approval' ? (
              <div className="form-grid">
                <Field label="Approvals needed">
                  <select className="select" value={d.required_approvals} onChange={(e) => set('required_approvals', Number(e.target.value))}>
                    {[1, 2, 3].map((n) => <option key={n} value={n}>{n}, from different people</option>)}
                  </select>
                </Field>
                <Field label="Priority">
                  <select className="select" value={d.priority} onChange={(e) => set('priority', e.target.value as Priority)}>
                    {(['low', 'normal', 'high', 'urgent'] as Priority[]).map((p) => <option key={p} value={p}>{PRIORITY_LABEL[p]}</option>)}
                  </select>
                </Field>
                <Field label="From" className="span-2">
                  <select className="select" value={d.approver_group} onChange={(e) => set('approver_group', e.target.value as Draft['approver_group'])}>
                    <option value="managers">Any Manager</option>
                    <option value="admins">Any Admin</option>
                    <option value="users">Named people</option>
                  </select>
                </Field>
                {d.approver_group === 'users' && (
                  <div className="span-2 stack-sm">
                    {approvers.map((u) => (
                      <label key={u.id} className="check">
                        <input type="checkbox" checked={d.approver_user_ids.includes(u.id)} onChange={(e) => set('approver_user_ids', e.target.checked ? [...d.approver_user_ids, u.id] : d.approver_user_ids.filter((x) => x !== u.id))} />
                        {u.name} <span className="muted small">{u.role === 'admin' ? 'Admin' : 'Manager'}</span>
                      </label>
                    ))}
                  </div>
                )}
              </div>
            ) : (
              <Field label="Reason shown to the person who placed the hold"><textarea className="textarea" value={d.decline_reason} onChange={(e) => set('decline_reason', e.target.value)} maxLength={2000} /></Field>
            )}
          </div>
          <label className="check"><input type="checkbox" checked={d.enabled} onChange={(e) => set('enabled', e.target.checked)} /> Rule is turned on</label>
          {error && <div className="callout brick">{error}</div>}
        </div>

        <aside className="panel" style={{ background: 'var(--surface-2)' }}>
          <div className="panel-head"><h3>Preview</h3>{preview.isFetching && <Spinner />}</div>
          <div className="panel-body">
            {preview.error ? (
              <div className="small muted">{preview.error instanceof ApiError ? preview.error.message : 'Fix the conditions to see a preview.'}</div>
            ) : preview.data ? (
              <div className="stack">
                <div>
                  <div className="countdown">{preview.data.total.toLocaleString()}</div>
                  <div className="small muted">existing bookings match these conditions</div>
                </div>
                <div className="row wrap" style={{ gap: 6 }}>
                  {preview.data.by_status.map((s) => <span key={s.status} className="tag">{STATUS_LABEL[s.status]} <span className="num" style={{ marginLeft: 5 }}>{s.count}</span></span>)}
                </div>
                <ul className="docs" style={{ margin: '0 -18px' }}>
                  {preview.data.sample.slice(0, 8).map((c) => (
                    <li key={c.id} style={{ padding: '7px 18px' }}>
                      <div style={{ minWidth: 0 }}>
                        <Link to={`/bookings/${c.id}`} target="_blank" className="small">{c.event_name ?? `#${c.id}`}</Link>
                        <div className="small muted">{fmtDate(c.event_date)} · {c.room_name ?? 'no room'} · {c.expected_attendees ?? '?'} people · {fmtDuration(c.duration_minutes)}</div>
                      </div>
                      <StatusPill status={c.status} />
                    </li>
                  ))}
                </ul>
                <div className="small muted">Matching ignores rule order; earlier rules may decide some of these first.</div>
              </div>
            ) : (
              <Spinner />
            )}
          </div>
        </aside>
      </div>
    </Dialog>
  );
}

function ValueInput({ c, onChange, rooms }: { c: Condition; onChange: (v: Condition['value']) => void; rooms: RoomOpt[] }) {
  const options =
    c.field === 'event_type' ? EVENT_TYPES.map((k) => ({ v: k as string | number, l: EVENT_TYPE_LABEL[k] }))
    : c.field === 'room_id' ? rooms.map((x) => ({ v: x.id as string | number, l: `${x.name} · ${x.venue}` }))
    : null;
  if (options) {
    if (c.op === 'in') {
      const vals = (Array.isArray(c.value) ? c.value : [c.value]) as (string | number)[];
      return (
        <select className="select" multiple value={vals.map(String)} style={{ height: 76, padding: 4 }} onChange={(e) => onChange([...e.target.selectedOptions].map((o) => (c.field === 'room_id' ? Number(o.value) : o.value)))}>
          {options.map((o) => <option key={o.v} value={o.v}>{o.l}</option>)}
        </select>
      );
    }
    return (
      <select className="select" value={String(c.value)} onChange={(e) => onChange(c.field === 'room_id' ? Number(e.target.value) : e.target.value)}>
        {options.map((o) => <option key={o.v} value={o.v}>{o.l}</option>)}
      </select>
    );
  }
  if (c.op === 'in') {
    return <input className="input" placeholder="e.g. 50, 100, 150" value={(Array.isArray(c.value) ? c.value : [c.value]).join(', ')} onChange={(e) => onChange(e.target.value.split(',').map((s) => s.trim()).filter(Boolean).map(Number).filter((n) => !Number.isNaN(n)))} />;
  }
  return <input className="input num" inputMode="decimal" value={String(c.value)} onChange={(e) => onChange(e.target.value === '' ? 0 : Number(e.target.value))} />;
}
