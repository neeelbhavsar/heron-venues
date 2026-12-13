import { config } from '../config.js';
import { EVENT_TYPES, STATUSES, WEBHOOK_EVENTS } from '../domain/types.js';

const iso = (example: string, description?: string) => ({ type: 'string', format: 'date-time', example, ...(description ? { description } : {}) });
const err = (description: string) => ({ description, content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } } });
const limited = {
  description: 'Rate limit exceeded. See Retry-After.',
  headers: { 'Retry-After': { schema: { type: 'integer' }, description: 'Seconds until the window resets' } },
  content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } },
};
const common = { '401': err('Missing, invalid or revoked API key'), '429': limited };

export const openApiSpec = {
  openapi: '3.0.3',
  info: {
    title: 'Heron Venues partner API',
    version: '1.0.0',
    description: [
      'For ticketing, catering, signage and other partner systems.',
      '',
      '**Authentication.** Send an API key created by an Admin (Settings → API keys): `Authorization: Bearer <key>`. Read-only keys can call the GET endpoints; read-write keys can also create and cancel bookings.',
      '',
      `**Rate limit.** Each key may make ${config.API_RATE_LIMIT_PER_MINUTE} requests per minute by default (an Admin can set another limit per key). Every response carries \`X-RateLimit-Limit\`, \`X-RateLimit-Remaining\` and \`X-RateLimit-Reset\`; past the limit the API answers 429 with \`Retry-After\`.`,
      '',
      '**Times.** Accepted and returned in ISO 8601 with a UTC offset. Booking times are returned with the venue\'s own offset (e.g. `2026-11-14T09:00:00+01:00`), so the local time at the venue reads directly; `local` repeats it with the IANA timezone.',
      '',
      '**Occupancy.** A room is busy from a booking\'s start until its end plus the organisation\'s changeover time (`occupied_until`). A booking may start exactly when the previous changeover ends.',
      '',
      '**Pagination.** Lists are ordered by last change and paged with an opaque `cursor`; pass `next_cursor` back until it is null.',
      '',
      `**Webhooks.** Admins can register URLs for ${WEBHOOK_EVENTS.map((e) => `\`${e}\``).join(', ')}. Deliveries are POSTed as JSON with \`X-Heron-Event\`, \`X-Heron-Event-Id\` and \`X-Heron-Signature: t=<unix>,v1=<hex>\`, where v1 = HMAC-SHA256(secret, "<t>.<raw body>"). Failed deliveries are retried with backoff.`,
    ].join('\n'),
  },
  servers: [{ url: '/api/v1' }],
  security: [{ bearer: [] }],
  components: {
    securitySchemes: { bearer: { type: 'http', scheme: 'bearer', description: 'API key' } },
    schemas: {
      Error: {
        type: 'object',
        properties: {
          error: {
            type: 'object',
            properties: { code: { type: 'string', example: 'room_unavailable' }, message: { type: 'string' }, details: {} },
          },
        },
      },
      Booking: {
        type: 'object',
        properties: {
          id: { type: 'integer', example: 1042 },
          external_reference: { type: 'string', nullable: true, example: 'TIX-88123' },
          status: { type: 'string', enum: STATUSES },
          event_name: { type: 'string', nullable: true, example: 'Annual sales kickoff' },
          event_type: { type: 'string', enum: EVENT_TYPES, nullable: true },
          expected_attendees: { type: 'integer', nullable: true, example: 240 },
          start: { ...iso('2026-11-14T09:00:00+01:00', 'Start, with the venue\'s UTC offset'), nullable: true },
          end: { ...iso('2026-11-14T17:30:00+01:00'), nullable: true },
          duration_minutes: { type: 'integer', nullable: true, description: 'Real elapsed minutes, including any clock change', example: 510 },
          occupied_until: { ...iso('2026-11-14T18:00:00+01:00', 'End plus changeover'), nullable: true },
          local: {
            type: 'object',
            properties: {
              date: { type: 'string', format: 'date', nullable: true },
              start_time: { type: 'string', example: '09:00', nullable: true },
              end_time: { type: 'string', example: '17:30', nullable: true },
              timezone: { type: 'string', example: 'Europe/Berlin', nullable: true },
            },
          },
          room: { type: 'object', nullable: true, properties: { id: { type: 'integer' }, name: { type: 'string' } } },
          venue: { type: 'object', nullable: true, properties: { id: { type: 'integer' }, name: { type: 'string' }, timezone: { type: 'string' } } },
          organiser: {
            type: 'object',
            properties: { id: { type: 'integer', nullable: true }, name: { type: 'string', nullable: true }, company: { type: 'string', nullable: true }, email: { type: 'string', nullable: true } },
          },
          processing_status: { type: 'string', enum: ['pending', 'processing', 'done', 'failed'], description: 'Reading of the uploaded request form' },
          decline_reason: { type: 'string', nullable: true },
          cancel_reason: { type: 'string', nullable: true },
          version: { type: 'integer' },
          created_at: iso('2026-10-01T08:12:44.120Z'),
          updated_at: iso('2026-10-03T14:01:09.512Z'),
        },
      },
      Room: {
        type: 'object',
        properties: {
          id: { type: 'integer' },
          name: { type: 'string', example: 'Great Hall' },
          capacity: { type: 'integer', example: 400 },
          venue: { type: 'object', properties: { id: { type: 'integer' }, name: { type: 'string' }, city: { type: 'string' }, timezone: { type: 'string', example: 'Europe/Berlin' } } },
        },
      },
    },
  },
  paths: {
    '/bookings': {
      get: {
        summary: 'List bookings',
        parameters: [
          { name: 'state', in: 'query', schema: { type: 'string' }, description: `Comma-separated states: ${STATUSES.join(', ')}` },
          { name: 'room_id', in: 'query', schema: { type: 'integer' } },
          { name: 'changed_since', in: 'query', schema: { type: 'string', format: 'date-time' }, description: 'Only bookings changed at or after this time (ISO 8601 with offset)' },
          { name: 'limit', in: 'query', schema: { type: 'integer', minimum: 1, maximum: 200, default: 50 } },
          { name: 'cursor', in: 'query', schema: { type: 'string' }, description: '`next_cursor` from the previous page' },
        ],
        responses: {
          '200': {
            description: 'A page of bookings, oldest change first',
            content: {
              'application/json': {
                schema: { type: 'object', properties: { data: { type: 'array', items: { $ref: '#/components/schemas/Booking' } }, next_cursor: { type: 'string', nullable: true } } },
              },
            },
          },
          '400': err('Invalid filter or cursor'),
          ...common,
        },
      },
      post: {
        summary: 'Create a booking request from a PDF',
        description: 'Creates a booking in the Requested state. The form is read in the background; poll the booking (or use webhooks) to follow it. Needs a read-write key.',
        requestBody: {
          required: true,
          content: {
            'multipart/form-data': {
              schema: {
                type: 'object',
                required: ['file'],
                properties: { file: { type: 'string', format: 'binary', description: 'Text-based PDF, up to 10 MB' }, external_reference: { type: 'string', maxLength: 255 } },
              },
            },
          },
        },
        responses: {
          '201': { description: 'Created', content: { 'application/json': { schema: { type: 'object', properties: { data: { $ref: '#/components/schemas/Booking' } } } } } },
          '400': err('Not a PDF, too large, or missing'),
          '403': err('Read-only key'),
          ...common,
        },
      },
    },
    '/bookings/{id}': {
      get: {
        summary: 'Get one booking',
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'integer' } }],
        responses: {
          '200': { description: 'The booking', content: { 'application/json': { schema: { type: 'object', properties: { data: { $ref: '#/components/schemas/Booking' } } } } } },
          '404': err('Not found in your organisation'),
          ...common,
        },
      },
    },
    '/bookings/{id}/cancel': {
      post: {
        summary: 'Cancel a Held or Confirmed booking',
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'integer' } }],
        requestBody: { required: true, content: { 'application/json': { schema: { type: 'object', required: ['reason'], properties: { reason: { type: 'string' } } } } } },
        responses: {
          '200': { description: 'Cancelled', content: { 'application/json': { schema: { type: 'object', properties: { data: { $ref: '#/components/schemas/Booking' } } } } } },
          '403': err('Read-only key'),
          '404': err('Not found'),
          '422': err('The booking is not Held or Confirmed'),
          ...common,
        },
      },
    },
    '/rooms': {
      get: {
        summary: 'List rooms',
        responses: { '200': { description: 'Rooms in use', content: { 'application/json': { schema: { type: 'object', properties: { data: { type: 'array', items: { $ref: '#/components/schemas/Room' } } } } } } }, ...common },
      },
    },
    '/rooms/{id}/availability': {
      get: {
        summary: 'Check whether a room is free',
        description: 'The room is free if no Held or Confirmed booking occupies it between `start` and `end` plus the changeover time.',
        parameters: [
          { name: 'id', in: 'path', required: true, schema: { type: 'integer' } },
          { name: 'start', in: 'query', required: true, schema: { type: 'string', format: 'date-time' }, example: '2026-11-14T09:00:00+01:00' },
          { name: 'end', in: 'query', required: true, schema: { type: 'string', format: 'date-time' }, example: '2026-11-14T17:30:00+01:00' },
        ],
        responses: {
          '200': {
            description: 'Availability',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: {
                    data: {
                      type: 'object',
                      properties: {
                        room: { $ref: '#/components/schemas/Room' },
                        available: { type: 'boolean' },
                        requested: { type: 'object', properties: { start: iso('2026-11-14T09:00:00+01:00'), end: iso('2026-11-14T17:30:00+01:00'), occupied_until: iso('2026-11-14T18:00:00+01:00'), changeover_minutes: { type: 'integer' } } },
                        conflicts: {
                          type: 'array',
                          items: { type: 'object', properties: { booking_id: { type: 'integer' }, status: { type: 'string' }, start: iso('2026-11-14T08:00:00+01:00'), end: iso('2026-11-14T09:30:00+01:00'), occupied_until: iso('2026-11-14T10:00:00+01:00') } },
                        },
                      },
                    },
                  },
                },
              },
            },
          },
          '400': err('Missing or invalid times'),
          '404': err('Room not found'),
          ...common,
        },
      },
    },
  },
} as const;
