import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { LAYOUTS, requestFormPdf } from '../../src/cli/requestForms.js';
import { extractBooking } from '../../src/domain/extraction/extract.js';
import { extractPdfText } from '../../src/domain/extraction/pdfText.js';

const samples = process.env.SAMPLES_DIR ?? join(__dirname, '..', '..', '..', 'samples');
const ctx = { rooms: ['Great Hall', 'Atrium', 'Studio Spree', 'River Room', 'Long Gallery'], today: '2026-12-13' };

async function read(pdf: Buffer) {
  const { text, pageCount } = await extractPdfText(new Uint8Array(pdf));
  return extractBooking(text, pageCount, ctx);
}
const values = (e: Awaited<ReturnType<typeof read>>) => Object.fromEntries(Object.entries(e.fields).map(([k, v]) => [k, v.value]));

describe('request form reader: provided samples', () => {
  it('reads sample-1 (labelled form)', async () => {
    const e = await read(readFileSync(join(samples, 'sample-1.pdf')));
    expect(values(e)).toEqual({
      organiser_name: 'Elena Vasquez',
      company: 'Corvid Analytics SL',
      contact_email: 'elena.vasquez@corvid.example',
      event_name: 'Customer advisory board',
      event_date: '2026-12-22',
      start_time: '13:00',
      end_time: '17:00',
      expected_attendees: 45,
      preferred_room: 'Atrium',
      event_type: 'conference',
    });
    for (const f of Object.values(e.fields)) {
      expect(f.confidence).toBeGreaterThanOrEqual(0);
      expect(f.confidence).toBeLessThanOrEqual(1);
    }
  });

  it('reads sample-2 (free text) with lower confidence', async () => {
    const e = await read(readFileSync(join(samples, 'sample-2.pdf')));
    expect(values(e)).toMatchObject({
      organiser_name: 'James Whitfield',
      company: 'Whitfield Music Promotions',
      contact_email: 'james@whitfieldmusic.example',
      event_name: 'Autumn strings night',
      event_date: '2026-12-29',
      start_time: '20:00',
      end_time: '23:00',
      expected_attendees: 320,
      preferred_room: 'Great Hall',
      event_type: 'concert',
    });
    expect(e.fields.event_date.confidence).toBeLessThan(e.fields.event_name.confidence);
  });

  it('reads sample-3 and suggests a corporate dinner', async () => {
    const e = await read(readFileSync(join(samples, 'sample-3.pdf')));
    expect(e.fields.event_type.value).toBe('corporate_dinner');
    expect(e.fields.end_time.value).toBe('22:30');
  });
});

describe('request form reader: other layouts', () => {
  const spec = {
    organiser: 'Lena Becker',
    company: 'Becker & Hart Ltd',
    email: 'lena@beckerhart.example',
    event: 'Becker-Hart wedding reception',
    date: '2027-11-14',
    start: '19:00',
    end: '01:00',
    attendees: 180,
    room: 'River Room',
  };
  for (const layout of LAYOUTS.filter((l) => l !== 'sparse')) {
    it(`reads the ${layout} layout`, async () => {
      const e = await read(requestFormPdf(spec, layout));
      expect(values(e)).toMatchObject({
        organiser_name: 'Lena Becker',
        contact_email: 'lena@beckerhart.example',
        event_date: '2027-11-14',
        start_time: '19:00',
        end_time: '01:00',
        expected_attendees: 180,
        preferred_room: 'River Room',
        event_type: 'wedding',
      });
    });
  }

  it('warns about what a sparse form leaves out', async () => {
    const e = await read(requestFormPdf({ organiser: 'Nadia Petrova', company: null, email: null, event: 'Book club anniversary', date: null, start: null, end: null, attendees: null, room: null }, 'sparse'));
    expect(e.fields.event_date.value).toBeNull();
    expect(e.fields.event_date.confidence).toBe(0);
    expect(e.warnings.length).toBeGreaterThan(0);
  });
});

describe('request form reader: plain text', () => {
  const read = (text: string) => extractBooking(text, 1, ctx);

  it('understands 12-hour ranges and written dates', () => {
    const e = read('Organiser: Sam Lee\nEvent: Product launch\nDate: Friday, 5th March 2027\nTime: 7-11pm\nGuests: about 80');
    expect(e.fields.event_date.value).toBe('2027-03-05');
    expect(e.fields.start_time.value).toBe('19:00');
    expect(e.fields.end_time.value).toBe('23:00');
    expect(e.fields.expected_attendees.value).toBe(80);
  });

  it('flags a weekday that does not match the date', () => {
    const e = read('Event: Gala dinner\nDate: Monday 5 March 2027\nTime: 18:00 - 23:00');
    expect(e.fields.event_date.value).toBe('2027-03-05');
    expect(e.warnings.join(' ')).toMatch(/Monday/i);
  });

  it('suggests an event type from keywords', () => {
    expect(read('Event: Spring trade show\nWe expect exhibitors and stands.').fields.event_type.value).toBe('exhibition');
    expect(read('Event: Quarterly catch-up').fields.event_type.value).toBe('other');
  });
});
