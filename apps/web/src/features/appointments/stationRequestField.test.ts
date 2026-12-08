import { describe, expect, it } from 'vitest';
import { emptyAppointment, stationRequestField } from './AppointmentFields';

const withStation = (nearestStation: string) => ({ ...emptyAppointment, nearestStation });

describe('stationRequestField', () => {
  it('sends nothing when the company station was left as it is', () => {
    expect(stationRequestField(withStation('本町駅'), '本町駅')).toEqual({});
    expect(stationRequestField(withStation(' 本町駅 '), '本町駅')).toEqual({});
    expect(stationRequestField(withStation(''), null)).toEqual({});
  });

  it('sends the station when it was changed or cleared', () => {
    expect(stationRequestField(withStation('京橋駅'), '本町駅')).toEqual({
      nearestStation: '京橋駅',
    });
    expect(stationRequestField(withStation('京橋駅'), null)).toEqual({ nearestStation: '京橋駅' });
    expect(stationRequestField(withStation(''), '本町駅')).toEqual({ nearestStation: '' });
  });

  it('leaves the company alone for a draft saved before the station was on the form', () => {
    const oldDraft = { ...emptyAppointment, nearestStation: undefined as unknown as string };
    expect(stationRequestField(oldDraft, '本町駅')).toEqual({});
  });
});
