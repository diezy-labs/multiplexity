// Mirror of valid_target_url in rust/app/src/notifications/stage_redact.rs; keep both lists in sync.
const TARGET_URL_MAX = 200;
const TARGET_PATHS = ['/activity', '/chat', '/board', '/settings', '/investigate', '/openshift', '/konga', '/'];
const TARGET_QUERY_KEYS = ['id', 'c', 'conversation', 'card', 'run', 'section', 'caseId'];
const QUERY_VALUE = /^[A-Za-z0-9_-]{1,64}$/;

/** True only for an internal SPA link the backend allowlist would also accept. */
export function isSafeTargetUrl(url: string): boolean {
  if (!url || url.length > TARGET_URL_MAX || !url.startsWith('/') || url.startsWith('//') || url.includes('\\')) return false;
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f-\u009f]/.test(url)) return false;
  const [path, query, ...rest] = url.split('?');
  if (rest.length || !TARGET_PATHS.includes(path)) return false;
  if (query === undefined) return true;
  if (!query) return false;
  return query.split('&').every(pair => {
    const eq = pair.indexOf('=');
    return eq > 0 && TARGET_QUERY_KEYS.includes(pair.slice(0, eq)) && QUERY_VALUE.test(pair.slice(eq + 1));
  });
}
