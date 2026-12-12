'use client';
import { LibraryApps } from '@/pages/Library';
import ThemeJsonEditor from '@/components/ThemeJsonEditor';
import Select from '@/components/Select';
import { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { signOut } from '@/client/auth';
import { parse } from 'jsonc-parser';
import AIProviderSettings from '@/components/AIProviderSettings';
import IntegrationsSettings from '@/components/IntegrationsSettings';
import NotificationSettings from '@/components/NotificationSettings';
import PoliciesSettings from '@/components/PoliciesSettings';
import { Button, Card, SecondaryShell, SecondarySidebar, useSnackbar, type McpIconName } from '@/components/ui';
import { FONT_OPTIONS, THEME_KEYS, defaultAppearance, type Appearance } from '@/lib/appearance';
import { applyAppearance } from '@/components/AppearanceProvider';
import { themePresets, selectedPreset } from '@/lib/themes';
import '@/styles/library.css';

const field = 'ui-field w-full';

type SettingsSectionId = 'Account' | 'AI' | 'Appearance' | 'Notifications' | 'Agent' | 'Apps' | 'Integrations' | 'Policies';

const SETTINGS_SECTIONS: readonly {
  readonly id: SettingsSectionId;
  readonly label: string;
  readonly icon: McpIconName;
  readonly description: string;
}[] = [
  { id: 'Account', label: 'Account', icon: 'user', description: 'Manage signed-in account identity and password credentials.' },
  { id: 'AI', label: 'AI Provider', icon: 'agent', description: 'Configure CLI & API AI providers, connection checks, and default models.' },
  { id: 'Appearance', label: 'Appearance', icon: 'sun', description: 'Switch Day/Dark themes, VS Code color presets, fonts, and layout sizing.' },
  { id: 'Notifications', label: 'Notifications', icon: 'notification', description: 'Choose which events notify you, set do-not-disturb, and tune toasts.' },
  { id: 'Agent', label: 'Agent', icon: 'workspace', description: 'Inspect your shared workspace root across connected AI providers.' },
  { id: 'Apps', label: 'Apps', icon: 'tool', description: 'Choose connected app shortcuts and manage app integration profiles.' },
  { id: 'Integrations', label: 'Integrations', icon: 'connectors', description: 'Configure GitHub Enterprise, Bitbucket, Bamboo, SonarQube, Jira, Checkmarx, Confluent & MCP.' },
  { id: 'Policies', label: 'Policies', icon: 'trust', description: 'Define non-prod environment allowlists, secret redaction, and execution guardrails.' },
];

export default function SettingsPage() {
  const { notify } = useSnackbar();
  const [params] = useSearchParams();
  const activeMeta = SETTINGS_SECTIONS.find(item => item.id.toLowerCase() === params.get('section')) ?? SETTINGS_SECTIONS[0];
  const section = activeMeta.id;
  const [username, setUsername] = useState('');
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [appearance, setAppearance] = useState<Appearance>(defaultAppearance);
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [workspace, setWorkspace] = useState('');

  useEffect(() => {
    fetch('/api/account').then(response => response.json()).then(data => { setUsername(data.account?.username ?? ''); }).catch(() => setMessage('Unable to load account.'));
    fetch('/api/appearance').then(response => response.json()).then(data => setAppearance(data)).catch(() => {});
    fetch('/api/artifacts').then(response => response.json()).then(data => setWorkspace(data.root ?? '')).catch(() => {});
  }, []);

  async function run(action: () => Promise<void>) {
    setBusy(true);
    setMessage('');
    try {
      await action();
    } catch (error) {
      const err = error instanceof Error ? error.message : 'Request failed.';
      setMessage(err);
      notify({ message: err, tone: 'danger' });
    } finally {
      setBusy(false);
    }
  }

  async function saveAppearance(value = appearance) {
    const response = await fetch('/api/appearance', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(value) });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error);
    applyAppearance(value);
    window.dispatchEvent(new Event('appearance-updated'));
    setMessage('Saved');
    notify({ message: 'Appearance saved', tone: 'success' });
  }

  async function importTheme(file?: File) {
    if (!file) return;
    if (file.size > 1000000 || /^config\.json$/i.test(file.name)) throw new Error('Choose a VS Code JSON/JSONC color theme file, max 1 MB.');
    const errors: import('jsonc-parser').ParseError[] = [];
    const theme = parse(await file.text(), errors, { allowTrailingComma: true });
    if (errors.length || !theme?.colors || typeof theme.colors !== 'object') throw new Error('File is not a valid VS Code color theme.');
    const colors = Object.fromEntries(
      Object.entries(theme.colors).filter(([key, color]) => THEME_KEYS.includes(key) && typeof color === 'string' && /^#([a-f0-9]{3,4}|[a-f0-9]{6}|[a-f0-9]{8})$/i.test(color)),
    );
    const value = { ...appearance, theme: (theme.type === 'light' || theme.type === 'vs' ? 'light' : 'dark') as 'light' | 'dark', colors } as Appearance;
    setAppearance(value);
    await saveAppearance(value);
  }

  return (
    <SecondaryShell
      className="text-[var(--ui-text)]"
      sidebar={(
        <SecondarySidebar
          ariaLabel="Settings sections"
          items={SETTINGS_SECTIONS.map(item => ({
            id: item.id,
            label: item.label,
            icon: item.icon,
            to: '/settings?' + new URLSearchParams({ section: item.id.toLowerCase() }),
            active: section === item.id,
            onClick: () => setMessage(''),
          }))}
        />
      )}
    >
      <section className="library-surface space-y-5" aria-label={activeMeta.label}>
        <div className="library-heading" style={{ marginBottom: '0.25rem' }}>
          <div>
            <h2>{activeMeta.label}</h2>
            <p>{activeMeta.description}</p>
          </div>
        </div>

        <div className={['Apps', 'AI', 'Integrations', 'Policies', 'Notifications'].includes(section) ? 'space-y-4' : 'max-w-xl space-y-4'}>
          {section === 'Apps' && <LibraryApps settings />}

          {section === 'Account' && (
            <Card tone="default" className="p-5 space-y-4">
              <div className="space-y-1">
                <span className="text-xs font-medium text-[var(--ui-text-muted)]">Signed-in user</span>
                <p className="text-sm font-semibold">{username || 'Loading…'}</p>
              </div>
              <label className="block text-sm">
                Current password
                <input type="password" autoComplete="current-password" aria-label="Current password" className={`${field} mt-1.5`} value={currentPassword} onChange={event => setCurrentPassword(event.target.value)} />
              </label>
              <label className="block text-sm">
                New password
                <input type="password" autoComplete="new-password" aria-label="New password" minLength={12} className={`${field} mt-1.5`} value={newPassword} onChange={event => setNewPassword(event.target.value)} />
              </label>
              <Button
                variant="primary"
                disabled={busy || newPassword.length < 12 || !currentPassword}
                onClick={() => void run(async () => {
                  const response = await fetch('/api/account', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ currentPassword, newPassword }) });
                  const data = await response.json();
                  if (!response.ok) throw new Error(data.error);
                  await signOut({ callbackUrl: '/login' });
                })}
              >
                Change Password
              </Button>
            </Card>
          )}

          {section === 'AI' && <AIProviderSettings />}

          {section === 'Appearance' && (
            <Card tone="default" className="p-5 space-y-4">
              <label className="block text-sm">
                Theme
                <Select
                  aria-label="Theme"
                  className={`${field} mt-1.5`}
                  value={selectedPreset(appearance)}
                  onChange={event => {
                    const preset = themePresets.find(item => item.id === event.target.value);
                    setAppearance({ ...appearance, theme: preset?.theme || event.target.value as 'dark' | 'light', colors: preset?.colors || {} });
                  }}
                >
                  <option value="dark">Dark (Charcoal)</option>
                  <option value="light">Day (Paper Warm)</option>
                  {themePresets.map(preset => <option key={preset.id} value={preset.id}>{preset.name}</option>)}
                  {selectedPreset(appearance) === 'custom' && <option value="custom">Custom</option>}
                </Select>
              </label>
              <label className="block text-sm">
                Font
                <Select aria-label="Font style" className={`${field} mt-1.5`} value={appearance.fontFamily} onChange={event => setAppearance({ ...appearance, fontFamily: event.target.value })}>
                  {FONT_OPTIONS.map(font => <option key={font}>{font}</option>)}
                </Select>
              </label>
              <div className="grid grid-cols-2 gap-3">
                <label className="text-sm">
                  Font size
                  <input aria-label="Font size" type="number" min={11} max={22} className={`${field} mt-1.5`} value={appearance.fontSize} onChange={event => { const n = Number.parseInt(event.target.value, 10); if (Number.isFinite(n)) setAppearance({ ...appearance, fontSize: n }); }} />
                </label>
                <label className="text-sm">
                  Terminal size
                  <input aria-label="Terminal font size" type="number" min={10} max={28} className={`${field} mt-1.5`} value={appearance.terminalFontSize} onChange={event => { const n = Number.parseInt(event.target.value, 10); if (Number.isFinite(n)) setAppearance({ ...appearance, terminalFontSize: n }); }} />
                </label>
              </div>
              <label className="block text-sm">
                VS Code color theme
                <input aria-label="Import VS Code theme" type="file" accept=".json,.jsonc" className="block mt-2 text-xs" onChange={event => void run(() => importTheme(event.target.files?.[0]))} />
              </label>
              <Button variant="primary" disabled={busy} onClick={() => void run(() => saveAppearance())}>Save appearance</Button>
              <ThemeJsonEditor appearance={appearance} onApply={async value => { await saveAppearance(value); setAppearance(value); }} />
            </Card>
          )}

          {section === 'Agent' && (
            <Card tone="default" className="p-5 space-y-4">
              <div className="space-y-1">
                <span className="text-xs font-medium text-[var(--ui-text-muted)]">Workspace root</span>
                <p className="text-sm break-all font-mono">{workspace || 'Loading…'}</p>
              </div>
              <div className="text-xs text-[var(--ui-text-muted)] space-y-1">
                <p>rules.md · steering.md · skills/ · artifacts/</p>
                <p>Same workspace shared across AI providers for this account. Snippet Vault items are excluded from agent context.</p>
              </div>
              <Link to="/artifacts" className="ui-button inline-flex">Open workspace</Link>
            </Card>
          )}

          {section === 'Integrations' && (
            <IntegrationsSettings initialKind={params.get('connector') === 'bitbucket' ? 'bitbucket' : params.get('connector') === 'ghes' ? 'ghes' : undefined} />
          )}

          {section === 'Notifications' && <NotificationSettings />}

          {section === 'Policies' && <PoliciesSettings />}

          {message && <p role="status" className="text-sm text-[var(--ui-text-muted)]">{message}</p>}
        </div>
      </section>
    </SecondaryShell>
  );
}
