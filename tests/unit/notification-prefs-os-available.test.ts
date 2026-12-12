import { describe, expect, it } from 'vitest';
import { parsePrefs } from '@/lib/notifications/types';

const base = {
  prefs: [{ category: 'ops', toast: true, inbox: true, os: false, minSeverity: 'info' }],
  settings: { dndUntil: null, toastDurationMs: null, osOnlyWhenUnfocused: true, osContentLevel: 'generic' },
};

describe('parsePrefs osAvailable', () => {
  it('is true only when the server sends true', () => {
    expect(parsePrefs({ ...base, osAvailable: true })?.osAvailable).toBe(true);
  });

  it('defaults to false when missing or not a boolean', () => {
    expect(parsePrefs(base)?.osAvailable).toBe(false);
    expect(parsePrefs({ ...base, osAvailable: 'yes' })?.osAvailable).toBe(false);
  });
});
