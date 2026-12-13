import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { Dialog, Empty, Field, PageHead, Spinner, useToast } from '../components/ui';
import { api, ApiError } from '../lib/api';
import { timezones, tzShort } from '../lib/format';
import type { Room, Venue } from '../lib/types';

export function VenuesPage() {
  const q = useQuery({ queryKey: ['venues', 'all'], queryFn: () => api.get<{ venues: Venue[] }>('/venues?include_archived=true').then((r) => r.venues) });
  const [venueDlg, setVenueDlg] = useState<Venue | 'new' | null>(null);
  const [roomDlg, setRoomDlg] = useState<{ venue: Venue; room: Room | null } | null>(null);

  return (
    <div className="page">
      <PageHead title="Venues & rooms" actions={<button className="btn primary" onClick={() => setVenueDlg('new')}>Add venue</button>}>
        Each venue has its own timezone; booking times are entered and shown in it.
      </PageHead>
      {q.isLoading ? (
        <div className="empty"><Spinner /></div>
      ) : !q.data?.length ? (
        <Empty title="No venues yet" />
      ) : (
        <div className="stack">
          {q.data.map((v) => (
            <section key={v.id} className="panel" style={v.archived_at ? { opacity: 0.6 } : undefined}>
              <div className="panel-head row between">
                <div>
                  <h2>{v.name} {v.archived_at && <span className="tag">Archived</span>}</h2>
                  <div className="small muted">{v.city ?? ''} · {v.timezone} ({tzShort(v.timezone)})</div>
                </div>
                <div className="row">
                  <button className="btn sm" onClick={() => setRoomDlg({ venue: v, room: null })} disabled={!!v.archived_at}>Add room</button>
                  <button className="btn sm ghost" onClick={() => setVenueDlg(v)}>Edit venue</button>
                </div>
              </div>
              {v.rooms.length ? (
                <table className="ledger">
                  <thead><tr><th>Room</th><th className="r">Capacity</th><th /></tr></thead>
                  <tbody>
                    {v.rooms.map((r) => (
                      <tr key={r.id} style={r.archived_at ? { opacity: 0.6 } : undefined}>
                        <td>{r.name} {r.archived_at && <span className="tag">Archived</span>}</td>
                        <td className="r num">{r.capacity}</td>
                        <td className="r">
                          <Link className="btn sm ghost" to={`/calendar?room=${r.id}`}>Calendar</Link>{' '}
                          <button className="btn sm" onClick={() => setRoomDlg({ venue: v, room: r })}>Edit</button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              ) : (
                <div className="panel-body muted small">No rooms yet.</div>
              )}
            </section>
          ))}
        </div>
      )}
      {venueDlg && <VenueDialog venue={venueDlg === 'new' ? null : venueDlg} onClose={() => setVenueDlg(null)} />}
      {roomDlg && <RoomDialog {...roomDlg} onClose={() => setRoomDlg(null)} />}
    </div>
  );
}

function useSave(onClose: () => void) {
  const qc = useQueryClient();
  const toast = useToast();
  const [error, setError] = useState<string | null>(null);
  const save = async (fn: () => Promise<unknown>) => {
    setError(null);
    try {
      await fn();
      qc.invalidateQueries({ queryKey: ['venues'] });
      toast('Saved.');
      onClose();
    } catch (e) {
      setError(e instanceof ApiError ? (e.isStale ? 'Someone else changed this first. Close and try again.' : e.message) : 'Could not save.');
    }
  };
  return { error, save };
}

function VenueDialog({ venue, onClose }: { venue: Venue | null; onClose: () => void }) {
  const [name, setName] = useState(venue?.name ?? '');
  const [city, setCity] = useState(venue?.city ?? '');
  const [tz, setTz] = useState(venue?.timezone ?? 'Europe/London');
  const { error, save } = useSave(onClose);
  return (
    <Dialog
      open
      onClose={onClose}
      title={venue ? `Edit ${venue.name}` : 'Add venue'}
      footer={
        <>
          {venue && (
            <button className="btn ghost" style={{ marginRight: 'auto' }} onClick={() => save(() => api.patch(`/venues/${venue.id}`, { version: venue.version, archived: !venue.archived_at }))}>
              {venue.archived_at ? 'Restore' : 'Archive'}
            </button>
          )}
          <button className="btn ghost" onClick={onClose}>Cancel</button>
          <button
            className="btn primary"
            disabled={!name.trim()}
            onClick={() => save(() => (venue ? api.patch(`/venues/${venue.id}`, { version: venue.version, name, city: city || null, timezone: tz }) : api.post('/venues', { name, city: city || null, timezone: tz })))}
          >
            Save
          </button>
        </>
      }
    >
      <div className="stack">
        <Field label="Name"><input className="input" value={name} onChange={(e) => setName(e.target.value)} autoFocus /></Field>
        <Field label="City"><input className="input" value={city} onChange={(e) => setCity(e.target.value)} /></Field>
        <Field label="Timezone" hint={venue ? 'Can only change while the venue has no held or confirmed bookings.' : undefined}>
          <select className="select" value={tz} onChange={(e) => setTz(e.target.value)}>
            {timezones().map((z) => <option key={z} value={z}>{z}</option>)}
          </select>
        </Field>
        {error && <div className="callout brick">{error}</div>}
      </div>
    </Dialog>
  );
}

function RoomDialog({ venue, room, onClose }: { venue: Venue; room: Room | null; onClose: () => void }) {
  const [name, setName] = useState(room?.name ?? '');
  const [capacity, setCapacity] = useState(room?.capacity.toString() ?? '');
  const { error, save } = useSave(onClose);
  return (
    <Dialog
      open
      onClose={onClose}
      title={room ? `Edit ${room.name}` : `Add a room to ${venue.name}`}
      footer={
        <>
          {room && (
            <button className="btn ghost" style={{ marginRight: 'auto' }} onClick={() => save(() => api.patch(`/venues/rooms/${room.id}`, { version: room.version, archived: !room.archived_at }))}>
              {room.archived_at ? 'Restore' : 'Archive'}
            </button>
          )}
          <button className="btn ghost" onClick={onClose}>Cancel</button>
          <button
            className="btn primary"
            disabled={!name.trim() || !Number(capacity)}
            onClick={() =>
              save(() =>
                room
                  ? api.patch(`/venues/rooms/${room.id}`, { version: room.version, name, capacity: Number(capacity) })
                  : api.post('/venues/rooms', { venue_id: venue.id, name, capacity: Number(capacity) }),
              )
            }
          >
            Save
          </button>
        </>
      }
    >
      <div className="stack">
        <Field label="Name"><input className="input" value={name} onChange={(e) => setName(e.target.value)} autoFocus /></Field>
        <Field label="Capacity (people)"><input className="input num" inputMode="numeric" value={capacity} onChange={(e) => setCapacity(e.target.value.replace(/\D/g, ''))} /></Field>
        {error && <div className="callout brick">{error}</div>}
      </div>
    </Dialog>
  );
}
