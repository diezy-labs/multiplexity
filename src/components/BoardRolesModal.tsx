'use client';
import { useCallback, useEffect, useState } from 'react';
import Dialog from '@/components/Dialog';
import Select from '@/components/Select';
import { Badge, Button, PanelTabs } from '@/components/ui';
import { PROVIDERS, SKILLS, type Effort, type Permission, type ProviderId } from '@/lib/ai/catalog';
import { boardApi, type AiProviderProfile, type BoardRole, type ExecutionMode } from '@/lib/board';

interface Props {
  roles: BoardRole[];
  profiles: AiProviderProfile[];
  onClose: () => void;
  onUpdated: () => Promise<void>;
}

export default function BoardRolesModal({ roles, profiles, onClose, onUpdated }: Props) {
  const [tab, setTab] = useState<'roles' | 'profiles'>('roles');
  const [creatingNew, setCreatingNew] = useState(roles.length === 0);
  const [selectedRoleId, setSelectedRoleId] = useState<string>(roles[0]?.id ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const selectedRole = creatingNew ? undefined : (roles.find(r => r.id === selectedRoleId) ?? roles[0]);

  const [roleName, setRoleName] = useState(selectedRole?.name ?? '');
  const [roleDesc, setRoleDesc] = useState(selectedRole?.description ?? '');
  const [rolePrompt, setRolePrompt] = useState(selectedRole?.systemPrompt ?? '');
  const [roleProvider, setRoleProvider] = useState<ProviderId>(selectedRole?.provider ?? 'openai');
  const [roleProfileId, setRoleProfileId] = useState<string>(selectedRole?.providerProfileId ?? '');
  const [roleModel, setRoleModel] = useState(selectedRole?.modelOverride ?? '');
  const [roleEffort, setRoleEffort] = useState<Effort>(selectedRole?.effort ?? 'default');
  const [rolePerm, setRolePerm] = useState<Permission>(selectedRole?.permission ?? 'ask');
  const [roleMode, setRoleMode] = useState<ExecutionMode>(selectedRole?.executionMode ?? 'api_analyze');
  const [roleSkills, setRoleSkills] = useState<string[]>(selectedRole?.skillIds ?? []);

  const [profLabel, setProfLabel] = useState('');
  const [profProvider, setProfProvider] = useState<ProviderId>('claude');
  const [profModel, setProfModel] = useState('');
  const [profKey, setProfKey] = useState('');
  const [profEndpoint, setProfEndpoint] = useState('');
  const [profCliPath, setProfCliPath] = useState('');

  const applyRoleToForm = useCallback((role: BoardRole) => {
    setRoleName(role.name);
    setRoleDesc(role.description);
    setRolePrompt(role.systemPrompt);
    setRoleProvider(role.provider);
    setRoleProfileId(role.providerProfileId ?? '');
    setRoleModel(role.modelOverride);
    setRoleEffort(role.effort);
    setRolePerm(role.permission);
    setRoleMode(role.executionMode);
    setRoleSkills(role.skillIds);
  }, []);

  const selectRole = useCallback((role: BoardRole) => {
    setCreatingNew(false);
    setSelectedRoleId(role.id);
    applyRoleToForm(role);
    setError('');
  }, [applyRoleToForm]);

  useEffect(() => {
    if (creatingNew) return;
    const match = roles.find(r => r.id === selectedRoleId) ?? roles[0];
    if (match) {
      if (match.id !== selectedRoleId) {
        setSelectedRoleId(match.id);
      }
      applyRoleToForm(match);
    } else {
      setSelectedRoleId('');
    }
  }, [roles, selectedRoleId, creatingNew, applyRoleToForm]);

  const handleSaveRole = async (createNew = false) => {
    setBusy(true);
    setError('');
    try {
      const matchingProfile = profiles.find(
        p => p.id === roleProfileId && p.provider === roleProvider
      );
      const payload = {
        name: roleName.trim() || 'Custom Role',
        description: roleDesc,
        systemPrompt: rolePrompt,
        skillIds: roleSkills,
        providerProfileId: matchingProfile ? matchingProfile.id : null,
        provider: roleProvider,
        modelOverride: roleModel.trim(),
        effort: roleEffort,
        permission: rolePerm,
        executionMode: roleMode,
        allowedMcp: [],
      };
      if (createNew || !selectedRole) {
        const res = await boardApi.createRole(payload);
        setCreatingNew(false);
        setSelectedRoleId(res.role.id);
        await onUpdated();
        selectRole(res.role);
      } else {
        await boardApi.updateRole(selectedRole.id, payload);
        await onUpdated();
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save role.');
    } finally {
      setBusy(false);
    }
  };

  const handleSaveProfile = async () => {
    setBusy(true);
    setError('');
    try {
      await boardApi.saveProfile({
        label: profLabel.trim(),
        provider: profProvider,
        model: profModel.trim(),
        apiKey: profKey.trim() || undefined,
        endpoint: profEndpoint.trim() || undefined,
        cliPath: profCliPath.trim() || undefined,
      });
      setProfLabel('');
      setProfKey('');
      setProfModel('');
      setProfEndpoint('');
      setProfCliPath('');
      await onUpdated();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save provider profile.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog title="Board Roles & Per-Role AI Providers" onClose={onClose} className="max-w-3xl">
      <div className="space-y-4">
        <PanelTabs
          ariaLabel="Roles and AI Profiles"
          size="sm"
          value={tab}
          onChange={setTab}
          tabs={[
            { id: 'roles', label: `Roles (${roles.length})` },
            { id: 'profiles', label: `AI Provider Profiles (${profiles.length})` },
          ]}
        />

        {error && (
          <div role="alert" className="rounded-lg border border-red-500/40 bg-red-500/10 px-3 py-2 text-xs text-red-400">
            {error}
          </div>
        )}

        {tab === 'roles' ? (
          <div className="grid gap-4 md:grid-cols-[200px_1fr]">
            <div className="space-y-1.5 border-r border-[var(--ui-border)] pr-3">
              {roles.map(role => (
                <button
                  key={role.id}
                  type="button"
                  onClick={() => selectRole(role)}
                  className={`w-full rounded-lg px-2.5 py-2 text-left text-xs transition-colors ${
                    role.id === selectedRole?.id
                      ? 'bg-[var(--ui-hover)] font-semibold text-[var(--ui-text)]'
                      : 'text-[var(--ui-text-muted)] hover:bg-[var(--ui-hover)]'
                  }`}
                >
                  <div className="truncate">{role.name}</div>
                  <div className="mt-0.5 truncate text-[10px] opacity-75">
                    {role.provider} {role.modelOverride ? `· ${role.modelOverride}` : ''}
                  </div>
                </button>
              ))}
              <Button
                type="button"
                size="sm"
                variant="secondary"
                className="mt-2 w-full"
                disabled={busy}
                onClick={() => {
                  setCreatingNew(true);
                  setSelectedRoleId('');
                  setRoleName('New Role');
                  setRoleDesc('');
                  setRolePrompt('Act as a specialist engineer for this board stage.');
                  setRoleModel('');
                  setRoleProfileId('');
                  setRoleSkills([]);
                  setError('');
                }}
              >
                + New Role
              </Button>
            </div>

            <div className="space-y-3">
              <div className="grid gap-3 sm:grid-cols-2">
                <label className="block space-y-1 text-xs">
                  <span className="text-[var(--ui-text-muted)]">Role Name</span>
                  <input className="ui-input w-full" value={roleName} onChange={e => setRoleName(e.target.value)} />
                </label>
                <label className="block space-y-1 text-xs">
                  <span className="text-[var(--ui-text-muted)]">Execution Mode</span>
                  <Select value={roleMode} onChange={e => setRoleMode(e.target.value as ExecutionMode)}>
                    <option value="api_analyze">API / Analyze (No Worktree)</option>
                    <option value="cli_worktree">CLI Coding Agent (Isolated Git Worktree)</option>
                  </Select>
                </label>
              </div>

              <div className="grid gap-3 sm:grid-cols-3">
                <label className="block space-y-1 text-xs">
                  <span className="text-[var(--ui-text-muted)]">AI Provider</span>
                  <Select
                    aria-label="AI Provider"
                    value={roleProvider}
                    onChange={e => {
                      const nextProvider = e.target.value as ProviderId;
                      setRoleProvider(nextProvider);
                      setRoleProfileId(prev =>
                        profiles.some(p => p.id === prev && p.provider === nextProvider) ? prev : ''
                      );
                    }}
                  >
                    {PROVIDERS.map(p => (
                      <option key={p.id} value={p.id}>
                        {p.name} ({p.mode.toUpperCase()})
                      </option>
                    ))}
                  </Select>
                </label>
                <label className="block space-y-1 text-xs">
                  <span className="text-[var(--ui-text-muted)]">Custom Profile (Optional)</span>
                  <Select value={roleProfileId} onChange={e => setRoleProfileId(e.target.value)}>
                    <option value="">Default AI Provider Settings</option>
                    {profiles
                      .filter(p => p.provider === roleProvider)
                      .map(p => (
                        <option key={p.id} value={p.id}>
                          {p.label}
                        </option>
                      ))}
                  </Select>
                </label>
                <label className="block space-y-1 text-xs">
                  <span className="text-[var(--ui-text-muted)]">Model Override</span>
                  <input
                    className="ui-input w-full"
                    placeholder="e.g. claude-sonnet-4-20250514"
                    value={roleModel}
                    onChange={e => setRoleModel(e.target.value)}
                  />
                </label>
              </div>

              <div className="grid gap-3 sm:grid-cols-2">
                <label className="block space-y-1 text-xs">
                  <span className="text-[var(--ui-text-muted)]">Reasoning Effort</span>
                  <Select value={roleEffort} onChange={e => setRoleEffort(e.target.value as Effort)}>
                    <option value="default">Default</option>
                    <option value="low">Low</option>
                    <option value="medium">Medium</option>
                    <option value="high">High</option>
                  </Select>
                </label>
                <label className="block space-y-1 text-xs">
                  <span className="text-[var(--ui-text-muted)]">Permission Policy</span>
                  <Select value={rolePerm} onChange={e => setRolePerm(e.target.value as Permission)}>
                    <option value="read-only">Read-Only</option>
                    <option value="ask">Ask Approval</option>
                    <option value="allow-all">Allow All (Worktree)</option>
                  </Select>
                </label>
              </div>

              <label className="block space-y-1 text-xs">
                <span className="text-[var(--ui-text-muted)]">System Prompt / Role Instructions</span>
                <textarea
                  rows={3}
                  className="ui-input w-full font-mono text-xs"
                  value={rolePrompt}
                  onChange={e => setRolePrompt(e.target.value)}
                />
              </label>

              <div className="space-y-1 text-xs">
                <span className="text-[var(--ui-text-muted)]">Attached Built-in Skills</span>
                <div className="flex flex-wrap gap-1.5">
                  {SKILLS.map(skill => {
                    const active = roleSkills.includes(skill.id);
                    return (
                      <button
                        key={skill.id}
                        type="button"
                        onClick={() =>
                          setRoleSkills(prev =>
                            active ? prev.filter(id => id !== skill.id) : [...prev, skill.id]
                          )
                        }
                        className={`rounded-md border px-2 py-1 text-[11px] ${
                          active
                            ? 'border-[var(--ui-brand)] bg-[var(--ui-hover)] text-[var(--ui-text)]'
                            : 'border-[var(--ui-border)] text-[var(--ui-text-muted)]'
                        }`}
                      >
                        {skill.label}
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="flex items-center justify-end gap-2 pt-2">
                {!creatingNew && selectedRole && roles.length > 1 && (
                  <Button
                    type="button"
                    size="sm"
                    variant="secondary"
                    disabled={busy}
                    onClick={async () => {
                      setBusy(true);
                      setError('');
                      try {
                        const fallbackId = roles.find(r => r.id !== selectedRole.id)?.id ?? '';
                        await boardApi.deleteRole(selectedRole.id);
                        setSelectedRoleId(fallbackId);
                        await onUpdated();
                      } catch (err) {
                        setError(err instanceof Error ? err.message : 'Failed to delete role.');
                      } finally {
                        setBusy(false);
                      }
                    }}
                  >
                    Delete Role
                  </Button>
                )}
                <Button
                  type="button"
                  size="sm"
                  disabled={busy}
                  onClick={() => void handleSaveRole(creatingNew || !selectedRoleId)}
                >
                  {!creatingNew && selectedRoleId ? 'Save Role' : 'Create Role'}
                </Button>
              </div>
            </div>
          </div>
        ) : (
          <div className="space-y-4">
            <p className="text-xs text-[var(--ui-text-muted)]">
              Add separate encrypted credentials or model profiles per user so multiple Roles can use distinct keys or endpoints.
            </p>
            <div className="grid gap-2 sm:grid-cols-3">
              <input
                className="ui-input text-xs"
                placeholder="Profile Label (e.g. Claude Reviewer)"
                value={profLabel}
                onChange={e => setProfLabel(e.target.value)}
              />
              <Select value={profProvider} onChange={e => setProfProvider(e.target.value as ProviderId)}>
                {PROVIDERS.map(p => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </Select>
              <input
                className="ui-input text-xs"
                placeholder="Model (e.g. gpt-4o-mini)"
                value={profModel}
                onChange={e => setProfModel(e.target.value)}
              />
              <input
                className="ui-input text-xs"
                type="password"
                placeholder="API Key (stored AES-256 encrypted)"
                value={profKey}
                onChange={e => setProfKey(e.target.value)}
              />
              <input
                className="ui-input text-xs"
                placeholder="Custom Endpoint (Ollama/Custom/Gemini)"
                value={profEndpoint}
                onChange={e => setProfEndpoint(e.target.value)}
              />
              <input
                className="ui-input text-xs"
                placeholder="CLI Path override (optional)"
                value={profCliPath}
                onChange={e => setProfCliPath(e.target.value)}
              />
            </div>
            <div className="flex justify-end">
              <Button type="button" size="sm" disabled={busy || !profLabel.trim()} onClick={() => void handleSaveProfile()}>
                Save Encrypted Profile
              </Button>
            </div>
            <div className="space-y-2 border-t border-[var(--ui-border)] pt-3">
              {profiles.map(profile => (
                <div
                  key={profile.id}
                  className="flex items-center justify-between rounded-lg border border-[var(--ui-border)] px-3 py-2 text-xs"
                >
                  <div className="space-y-0.5">
                    <div className="flex items-center gap-2 font-medium">
                      <span>{profile.label}</span>
                      <Badge tone="accent">{profile.provider}</Badge>
                      {profile.hasKey && <Badge tone="success">Key Saved</Badge>}
                    </div>
                    <div className="text-[11px] text-[var(--ui-text-muted)]">
                      Model: {profile.model || '(default)'} {profile.endpoint ? `· ${profile.endpoint}` : ''}
                    </div>
                  </div>
                  <Button
                    type="button"
                    size="sm"
                    variant="secondary"
                    disabled={busy}
                    onClick={async () => {
                      setBusy(true);
                      try {
                        await boardApi.deleteProfile(profile.id);
                        await onUpdated();
                      } finally {
                        setBusy(false);
                      }
                    }}
                  >
                    Remove
                  </Button>
                </div>
              ))}
              {profiles.length === 0 && (
                <p className="text-xs text-[var(--ui-text-muted)]">
                  No custom profiles yet. Roles will fall back to your main AI Providers settings.
                </p>
              )}
            </div>
          </div>
        )}
      </div>
    </Dialog>
  );
}
