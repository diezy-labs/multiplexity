import { describe, expect, it } from 'vitest';
import {
  convertEpochOffline,
  decodeJwtOffline,
  expandNestedJsonStrings,
  filterLinesWithRegex,
  formatJsonText,
  stripAnsiCodes,
  transformEncodingOffline,
} from '@/lib/toolbox/utils';

describe('toolbox offline utilities', () => {
  it('strips ANSI codes and expands nested JSON strings', () => {
    const raw = '\x1b[32m{"outer":"{\\"inner\\":123}"}\x1b[0m';
    expect(stripAnsiCodes(raw)).toBe('{"outer":"{\\"inner\\":123}"}');
    const formatted = formatJsonText(raw);
    expect(formatted.ok).toBe(true);
    expect(formatted.output).toContain('"inner": 123');
    expect(expandNestedJsonStrings('{"a":"[1,2]"}')).toEqual({ a: [1, 2] });
  });

  it('decodes JWT offline without network calls', () => {
    const h = btoa(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).replace(/=/g, '');
    const p = btoa(JSON.stringify({ sub: 'dev-1', role: 'pilot' })).replace(/=/g, '');
    const res = decodeJwtOffline(`Bearer ${h}.${p}.sig`);
    expect(res.error).toBeUndefined();
    expect(res.header?.alg).toBe('HS256');
    expect(res.payload?.sub).toBe('dev-1');
  });

  it('filters log lines with regex and reports invalid patterns safely', () => {
    const ok = filterLinesWithRegex('INFO ok\nERROR boom\nWARN retry', 'ERROR|WARN');
    expect(ok.matches).toEqual(['ERROR boom', 'WARN retry']);
    const bad = filterLinesWithRegex('abc', '([unclosed');
    expect(bad.error).toBeTruthy();
  });

  it('converts epoch seconds/ms and ISO timestamps offline', () => {
    const fromSec = convertEpochOffline('1700000000');
    expect(fromSec.iso).toBe('2023-11-14T22:13:20.000Z');
    expect(fromSec.millis).toBe(1700000000000);
    const fromIso = convertEpochOffline('2023-11-14T22:13:20.000Z');
    expect(fromIso.seconds).toBe(1700000000);
    expect(convertEpochOffline('not-a-date').error).toBeTruthy();
  });

  it('encodes and decodes Base64, URL, and HTML entities offline', () => {
    const b64 = transformEncodingOffline('hello world ✓', 'base64-encode');
    expect(b64.error).toBeUndefined();
    expect(transformEncodingOffline(b64.output, 'base64-decode').output).toBe('hello world ✓');
    expect(transformEncodingOffline('a b&c=1', 'url-encode').output).toBe('a%20b%26c%3D1');
    expect(transformEncodingOffline('<script>', 'html-escape').output).toBe('&lt;script&gt;');
  });
});
