import { updateAppointmentDetailsRequestSchema } from '@telesales/shared';
import { describe, expect, it } from 'vitest';

const parse = (nearestStation?: string | null) =>
  updateAppointmentDetailsRequestSchema.parse({
    expectedVersion: 1,
    format: 'VISIT',
    ...(nearestStation === undefined ? {} : { nearestStation }),
  }).nearestStation;

describe('最寄駅 from the appointment form', () => {
  it('leaves the company station alone when not sent', () => {
    expect(parse()).toBeUndefined();
  });

  it('clears it when sent empty', () => {
    expect(parse('')).toBeNull();
    expect(parse('   ')).toBeNull();
    expect(parse(null)).toBeNull();
  });

  it('trims a changed station', () => {
    expect(parse(' 京橋駅 ')).toBe('京橋駅');
  });

  it('allows at most 100 characters, like the company field', () => {
    expect(() => parse('駅'.repeat(101))).toThrow();
  });
});
