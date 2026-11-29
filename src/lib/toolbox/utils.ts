export function stripAnsiCodes(input: string): string {
  // eslint-disable-next-line no-control-regex
  return input.replace(/\x1b\[[0-9;]*m/g, '');
}

export function expandNestedJsonStrings(value: unknown, depth = 0, maxDepth = 5): unknown {
  if (depth >= maxDepth || value === null || value === undefined) {
    return value;
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (
      trimmed.length >= 2 &&
      ((trimmed.startsWith('{') && trimmed.endsWith('}')) ||
        (trimmed.startsWith('[') && trimmed.endsWith(']')))
    ) {
      try {
        const parsed = JSON.parse(trimmed) as unknown;
        return expandNestedJsonStrings(parsed, depth + 1, maxDepth);
      } catch {
        return value;
      }
    }
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => expandNestedJsonStrings(item, depth + 1, maxDepth));
  }
  if (typeof value === 'object') {
    const obj = value as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(obj)) {
      out[key] = expandNestedJsonStrings(obj[key], depth + 1, maxDepth);
    }
    return out;
  }
  return value;
}

export function formatJsonText(raw: string): { ok: boolean; output: string; error?: string } {
  const clean = stripAnsiCodes(raw).trim();
  if (!clean) return { ok: true, output: '' };
  try {
    const parsed = JSON.parse(clean) as unknown;
    return {
      ok: true,
      output: JSON.stringify(expandNestedJsonStrings(parsed), null, 2),
    };
  } catch (err) {
    return {
      ok: false,
      output: clean,
      error: err instanceof Error ? err.message : 'Invalid JSON.',
    };
  }
}

export function decodeJwtOffline(token: string): {
  header?: Record<string, unknown>;
  payload?: Record<string, unknown>;
  error?: string;
} {
  const parts = token.trim().replace(/^Bearer\s+/i, '').split('.');
  if (parts.length < 2) {
    return { error: 'JWT must include at least header.payload.' };
  }
  try {
    const decodePart = (segment: string) => {
      const b64 = segment.replace(/-/g, '+').replace(/_/g, '/');
      const padded = b64 + '='.repeat((4 - (b64.length % 4)) % 4);
      const binary = atob(padded);
      const bytes = Uint8Array.from(binary, (c) => c.charCodeAt(0));
      return JSON.parse(new TextDecoder().decode(bytes)) as Record<string, unknown>;
    };
    return {
      header: decodePart(parts[0]),
      payload: decodePart(parts[1]),
    };
  } catch {
    return { error: 'Failed to decode Base64Url/JSON from JWT.' };
  }
}

export function filterLinesWithRegex(
  text: string,
  pattern: string,
): { matches: string[]; error?: string } {
  if (!pattern.trim()) return { matches: text.split(/\r?\n/) };
  try {
    const re = new RegExp(pattern, 'i');
    return {
      matches: text.split(/\r?\n/).filter((line) => re.test(line)),
    };
  } catch (err) {
    return {
      matches: [],
      error: err instanceof Error ? err.message : 'Invalid regex pattern.',
    };
  }
}

export function convertEpochOffline(raw: string): {
  iso?: string;
  utc?: string;
  local?: string;
  seconds?: number;
  millis?: number;
  error?: string;
} {
  const value = raw.trim();
  if (!value) return {};
  let ms: number;
  if (/^-?\d+(\.\d+)?$/.test(value)) {
    const num = Number(value);
    if (!Number.isFinite(num)) return { error: 'Invalid numeric timestamp.' };
    ms = Math.abs(num) < 1e11 ? Math.round(num * 1000) : Math.round(num);
  } else {
    const parsed = Date.parse(value);
    if (Number.isNaN(parsed)) return { error: 'Enter epoch seconds/ms or a valid ISO/date string.' };
    ms = parsed;
  }
  const date = new Date(ms);
  if (Number.isNaN(date.getTime())) return { error: 'Timestamp out of range.' };
  return {
    iso: date.toISOString(),
    utc: date.toUTCString(),
    local: date.toLocaleString(),
    seconds: Math.floor(ms / 1000),
    millis: ms,
  };
}

export type EncodeMode =
  | 'base64-encode'
  | 'base64-decode'
  | 'url-encode'
  | 'url-decode'
  | 'html-escape'
  | 'html-unescape';

export function transformEncodingOffline(
  input: string,
  mode: EncodeMode,
): { output: string; error?: string } {
  try {
    switch (mode) {
      case 'base64-encode': {
        const bytes = new TextEncoder().encode(input);
        let bin = '';
        bytes.forEach((b) => {
          bin += String.fromCharCode(b);
        });
        return { output: btoa(bin) };
      }
      case 'base64-decode': {
        const clean = input.trim().replace(/-/g, '+').replace(/_/g, '/');
        const padded = clean + '='.repeat((4 - (clean.length % 4)) % 4);
        const bin = atob(padded);
        const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
        return { output: new TextDecoder().decode(bytes) };
      }
      case 'url-encode':
        return { output: encodeURIComponent(input) };
      case 'url-decode':
        return { output: decodeURIComponent(input) };
      case 'html-escape':
        return {
          output: input
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#39;'),
        };
      case 'html-unescape':
        return {
          output: input
            .replace(/&lt;/g, '<')
            .replace(/&gt;/g, '>')
            .replace(/&quot;/g, '"')
            .replace(/&#39;/g, "'")
            .replace(/&amp;/g, '&'),
        };
    }
  } catch (err) {
    return {
      output: '',
      error: err instanceof Error ? err.message : 'Transform failed.',
    };
  }
}
