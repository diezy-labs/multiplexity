'use client';
import { useEffect, useState } from 'react';
import Select from '@/components/Select';
import { Button, Card, Switch } from '@/components/ui';
import { fetchPrefs, savePrefs } from '@/lib/notifications/notificationsApi';
import {
  NOTIFICATION_CATEGORIES,
  type CategoryPref,
  type NotificationCategory,
  type NotificationPrefs,
  type NotificationSeverity,
} from '@/lib/notifications/types';

const CATEGORY_LABELS: Record<NotificationCategory, string> = {
  ops: 'Operations',
  guard: 'Policy guard',
  agent: 'Agent',
  board: 'Board',
  job: 'Jobs',
  connection: 'Connections',
  system: 'System',
};

const SEVERITY_OPTIONS: { value: NotificationSeverity; label: string }[] = [
  { value: 'info', label: 'All events' },
  { value: 'success', label: 'Success and above' },
  { value: 'warning', label: 'Warning and above' },
  { value: 'critical', label: 'Critical only' },
];

const DND_PRESETS = [
  { hours: 1, label: '1 hour' },
  { hours: 4, label: '4 hours' },
  { hours: 24, label: '24 hours' },
];

const DURATION_OPTIONS = [
  { value: '', label: 'Default (4.5 s)' },
  { value: '3000', label: '3 s' },
  { value: '6000', label: '6 s' },
  { value: '10000', label: '10 s' },
  { value: '15000', label: '15 s' },
  { value: '30000', label: '30 s' },
];

const HOUR_MS = 3_600_000;

const defaultPref = (category: NotificationCategory): CategoryPref => ({
  category,
  toast: true,
  inbox: true,
  os: false,
  minSeverity: 'info',
});

/** Always seven rows, in the fixed category order. */
function withAllCategories(prefs: CategoryPref[]): CategoryPref[] {
  return NOTIFICATION_CATEGORIES.map(category => prefs.find(p => p.category === category) ?? defaultPref(category));
}

function dndIsActive(dndUntil: string | null): boolean {
  const until = dndUntil ? Date.parse(dndUntil) : NaN;
  return Number.isFinite(until) && until > Date.now();
}

// The Desktop column and focus switch show only when the host can send OS notifications (`osAvailable`).
export default function NotificationSettings() {
  const [loaded, setLoaded] = useState<NotificationPrefs | null>(null);
  const [prefs, setPrefs] = useState<CategoryPref[]>([]);
  const [dndUntil, setDndUntil] = useState<string | null>(null);
  const [duration, setDuration] = useState('');
  const [onlyUnfocused, setOnlyUnfocused] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  function apply(next: NotificationPrefs) {
    setLoaded(next);
    setPrefs(withAllCategories(next.prefs));
    setDndUntil(next.settings.dndUntil);
    setDuration(next.settings.toastDurationMs == null ? '' : String(next.settings.toastDurationMs));
    setOnlyUnfocused(next.settings.osOnlyWhenUnfocused);
  }

  useEffect(() => {
    const controller = new AbortController();
    fetchPrefs(controller.signal)
      .then(next => {
        if (next) apply(next);
        else setLoadError('Unable to load notification settings.');
      })
      .catch(() => {
        if (!controller.signal.aborted) setLoadError('Unable to load notification settings.');
      });
    return () => controller.abort();
  }, []);

  function change(category: NotificationCategory, patch: Partial<CategoryPref>) {
    setPrefs(rows => rows.map(row => (row.category === category ? { ...row, ...patch } : row)));
  }

  async function save() {
    setBusy(true);
    setError('');
    setMessage('');
    try {
      apply(await savePrefs({
        prefs,
        settings: { dndUntil, toastDurationMs: duration ? Number(duration) : null, osOnlyWhenUnfocused: onlyUnfocused },
      }));
      setMessage('Notification settings saved.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save notification settings.');
    } finally {
      setBusy(false);
    }
  }

  if (loadError) return <p role="alert" className="text-sm text-[var(--ui-danger-fg)]">{loadError}</p>;
  if (!loaded) return <p role="status" className="text-sm text-[var(--ui-text-muted)]">Loading…</p>;

  const paused = dndIsActive(dndUntil);
  const osAvailable = loaded.osAvailable;
  const durationOptions = DURATION_OPTIONS.some(o => o.value === duration)
    ? DURATION_OPTIONS
    : [...DURATION_OPTIONS, { value: duration, label: `${Number(duration) / 1000} s` }];

  return (
    <div className="space-y-4">
      <Card tone="default" className="p-5 space-y-3">
        <h3 className="text-sm font-semibold">Categories</h3>
        <p className="text-xs text-[var(--ui-text-muted)]">Toasts show only for warning and critical notifications.</p>
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="text-left text-xs text-[var(--ui-text-muted)]">
                <th scope="col" className="py-2 pr-3 font-medium">Category</th>
                <th scope="col" className="py-2 pr-3 font-medium">Notification list</th>
                <th scope="col" className="py-2 pr-3 font-medium">Toast</th>
                {osAvailable && <th scope="col" className="py-2 pr-3 font-medium">Desktop</th>}
                <th scope="col" className="py-2 font-medium">Toast and alert level</th>
              </tr>
            </thead>
            <tbody>
              {prefs.map(row => {
                const label = CATEGORY_LABELS[row.category];
                return (
                  <tr key={row.category} className="border-t border-[var(--ui-border)]">
                    <th scope="row" className="py-2 pr-3 text-left font-medium">{label}</th>
                    <td className="py-2 pr-3">
                      <Switch
                        ariaLabel={`${label} notification list`}
                        checked={row.inbox}
                        onCheckedChange={inbox => change(row.category, inbox ? { inbox } : { inbox, toast: false })}
                      />
                    </td>
                    <td className="py-2 pr-3">
                      <Switch
                        ariaLabel={`${label} toast`}
                        checked={row.toast && row.inbox}
                        disabled={!row.inbox}
                        onCheckedChange={toast => change(row.category, { toast })}
                      />
                    </td>
                    {osAvailable && (
                      <td className="py-2 pr-3">
                        <Switch
                          ariaLabel={`${label} desktop`}
                          checked={row.os}
                          onCheckedChange={os => change(row.category, { os })}
                        />
                      </td>
                    )}
                    <td className="py-2">
                      <Select
                        aria-label={`${label} minimum severity`}
                        className="ui-field w-44"
                        value={row.minSeverity}
                        onChange={event => change(row.category, { minSeverity: event.target.value as NotificationSeverity })}
                      >
                        {SEVERITY_OPTIONS.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
                      </Select>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        <p className="text-xs text-[var(--ui-text-muted)]">
          A toast needs the notification list, so turning the list off also turns the toast off. The level only limits toasts;
          every event still reaches the list. Toasts appear only for warning and critical events.
          {osAvailable && ' Desktop alerts follow the same level and show only a generic title, never the details.'}
        </p>
      </Card>

      <Card tone="default" className="p-5 space-y-3">
        <h3 className="text-sm font-semibold">Do not disturb</h3>
        {paused ? (
          <div className="flex flex-wrap items-center gap-3 text-sm">
            <span>Toasts are paused until {new Date(dndUntil as string).toLocaleString()}.</span>
            <Button onClick={() => setDndUntil(null)}>Resume now</Button>
          </div>
        ) : (
          <label className="block text-sm">
            Pause toasts for
            <Select
              aria-label="Pause toasts for"
              className="ui-field w-44 mt-1.5"
              value=""
              onChange={event => {
                const hours = Number(event.target.value);
                if (hours) setDndUntil(new Date(Date.now() + hours * HOUR_MS).toISOString());
              }}
            >
              <option value="">Not paused</option>
              {DND_PRESETS.map(preset => <option key={preset.hours} value={preset.hours}>{preset.label}</option>)}
            </Select>
          </label>
        )}
        <p className="text-xs text-[var(--ui-text-muted)]">
          Pausing mutes toasts and desktop alerts. New events still arrive in the notification list.
        </p>
      </Card>

      <Card tone="default" className="p-5 space-y-3">
        <h3 className="text-sm font-semibold">Toast and history</h3>
        <label className="block text-sm">
          Toast duration
          <Select
            aria-label="Toast duration"
            className="ui-field w-44 mt-1.5"
            value={duration}
            onChange={event => setDuration(event.target.value)}
          >
            {durationOptions.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
          </Select>
        </label>
        {osAvailable && (
          <div className="flex items-center gap-3 text-sm">
            <Switch
              ariaLabel="Desktop alerts only when the app is in the background"
              checked={onlyUnfocused}
              onCheckedChange={setOnlyUnfocused}
            />
            <span>Show desktop alerts only when the app is in the background</span>
          </div>
        )}
        <p className="text-xs text-[var(--ui-text-muted)]">
          The list keeps 30 days of history and up to 2000 notifications. Saved notifications are never removed.
        </p>
      </Card>

      <div className="flex items-center gap-3">
        <Button variant="primary" disabled={busy} onClick={() => void save()}>Save notification settings</Button>
        {error && <p role="alert" className="text-xs text-[var(--ui-danger-fg)]">{error}</p>}
        {message && <p role="status" className="text-xs text-[var(--ui-text-muted)]">{message}</p>}
      </div>
    </div>
  );
}
