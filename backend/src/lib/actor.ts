import type { Role } from '../domain/types.js';

/** Who is doing something: a signed-in user, a partner system's API key, or a background job. */
export type Actor =
  | { type: 'user'; id: number; orgId: number; role: Role; name: string; email: string }
  | { type: 'api_key'; id: number; orgId: number; name: string; access: 'read' | 'read_write'; createdBy: number }
  | { type: 'system'; orgId: number; name: string };

export function actorLabel(a: Actor): string {
  switch (a.type) {
    case 'user':
      return `${a.name} <${a.email}>`;
    case 'api_key':
      return `API key "${a.name}"`;
    case 'system':
      return a.name;
  }
}

export function actorId(a: Actor): number | null {
  return a.type === 'system' ? null : a.id;
}

export function systemActor(orgId: number, name = 'System'): Actor {
  return { type: 'system', orgId, name };
}
