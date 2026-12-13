import { Emitter } from '@socket.io/redis-emitter';
import { newRedis } from './redis.js';

/**
 * Publishes realtime events through Redis so that every API instance (and the
 * worker) can reach sockets connected to any other instance.
 *
 * Events carry ids and versions only; clients refetch through the normal,
 * permission-checked API. That way a socket never leaks data its user can't see.
 */
let emitter: Emitter | undefined;
function getEmitter(): Emitter {
  if (!emitter) emitter = new Emitter(newRedis());
  return emitter;
}

export function orgRoom(orgId: number) {
  return `org:${orgId}`;
}
export function bookingRoom(bookingId: number) {
  return `booking:${bookingId}`;
}
export function userRoom(userId: number) {
  return `user:${userId}`;
}

export interface BookingChangedEvent {
  bookingId: number;
  version: number;
  status: string;
  roomId: number | null;
  by: string;
  kind: string;
}

export function emitBookingChanged(orgId: number, e: BookingChangedEvent): void {
  const em = getEmitter();
  em.to(orgRoom(orgId)).emit('booking:changed', e);
  em.to(bookingRoom(e.bookingId)).emit('booking:changed', e);
}

export function emitToUser(userId: number, event: string, payload: unknown): void {
  getEmitter().to(userRoom(userId)).emit(event, payload);
}

export function emitToOrg(orgId: number, event: string, payload: unknown): void {
  getEmitter().to(orgRoom(orgId)).emit(event, payload);
}
