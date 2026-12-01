import { describe, expect, it } from 'vitest';
import { parseSentence, untilLabel } from '../src/lib/parse.js';

const at = new Date(2026, 11, 8, 21, 5); // 8 Dec, 21:05 local

describe('sentence parser', () => {
  it('reads the design sentence', () => {
    const p = parseSentence('Buy wine, up to £50, until midnight.', at);
    expect(p).toMatchObject({ spend: '50', category: 'wine', until: { h: 23, m: 59 }, shops: 'verified', questions: [] });
    expect(untilLabel(p.until!)).toBe('23:59 tonight');
  });

  it('reads other ways of saying it', () => {
    expect(parseSentence('Get me a nice red, no more than 30 quid, until 10pm', at)).toMatchObject({ spend: '30', category: 'wine', until: { h: 22, m: 0 } });
    expect(parseSentence('spend up to 25 on beer till 22:30', at)).toMatchObject({ spend: '25', category: 'beer', until: { h: 22, m: 30 } });
    expect(parseSentence('Buy a bottle of gin for €40 for the next 2 hours', at)).toMatchObject({ spend: '40', category: 'spirits', until: { h: 23, m: 5 } });
    expect(parseSentence('Buy wine, max 12.50, tonight', at)).toMatchObject({ spend: '12.5', until: { h: 23, m: 59 } });
    expect(parseSentence('wine up to 50 CCD until 11pm', at)).toMatchObject({ spend: '50', until: { h: 23, m: 0 } });
  });

  it('does not take the price for a time, or a time for a price', () => {
    expect(parseSentence('Buy wine up to £50 until 9pm', at)).toMatchObject({ spend: '50', until: { h: 21, m: 0 } });
    expect(parseSentence('Buy wine until 11:30', at).spend).toBeUndefined();
  });

  it('asks in plain English for what is missing, in chip order', () => {
    expect(parseSentence('Buy wine', at).questions).toEqual(['How much can it spend?', 'Until when?']);
    expect(parseSentence('up to £50 until midnight', at).questions).toEqual(['What can it buy?']);
    expect(parseSentence('', at).questions).toEqual(['How much can it spend?', 'What can it buy?', 'Until when?']);
  });

  it('a span that runs past midnight stops at 23:59', () => {
    expect(parseSentence('buy wine up to 20 for 3 hours', at).until).toEqual({ h: 23, m: 59 });
  });
});
