'use client';
import BrandMark from '@/components/BrandMark';
import { Button, Card } from '@/components/ui';

import { useState, useEffect, FormEvent } from 'react';
import { signIn } from '@/client/auth';
import { useNavigate } from 'react-router-dom';

export default function LoginPage() {
  const navigate = useNavigate();
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [isLoading, setIsLoading] = useState(false);
  const [setupRequired, setSetupRequired] = useState(false);
  const [checkingSetup, setCheckingSetup] = useState(true);

  useEffect(() => {
    fetch('/api/auth/desktop-setup')
      .then(async response => {
        if (response.ok) setSetupRequired((await response.json()).setupRequired);
      })
      .catch(() => setError('Unable to check initial configuration. Reload the page.'))
      .finally(() => setCheckingSetup(false));
  }, []);

  async function handleSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setError('');
    setIsLoading(true);

    try {
      if (setupRequired) {
        const response = await fetch('/api/auth/desktop-setup', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ username, password }),
        });
        if (!response.ok) {
          setError((await response.json()).error || 'Failed to create account');
          if (response.status === 409) setSetupRequired(false);
          return;
        }
        setSetupRequired(false);
      }
      const result = await signIn('credentials', {
        username,
        password,
        redirect: false,
      });

      if (result?.error) {
        setError('Invalid username or password');
      } else {
        const callback=new URLSearchParams(window.location.search).get('callbackUrl')||'/';
        const target=new URL(callback,window.location.origin);
        navigate(target.origin===window.location.origin?target.pathname+target.search:'/');
      }
    } catch {
      setError('Invalid username or password');
    } finally {
      setIsLoading(false);
    }
  }

  return (
    <div className="min-h-dvh flex items-center justify-center bg-[var(--ui-canvas)] text-[var(--ui-text)] px-4">
      <Card as="div" className="w-full max-w-md p-8 shadow-lg">
        <h1 className="text-2xl font-bold text-center tracking-tight mb-6">
          <span className="inline-flex items-center gap-3"><BrandMark size={40} />Multiplexity</span>
        </h1>

        {setupRequired && (
          <p className="text-sm text-[var(--ui-text-muted)] mb-5">
            Create a local account for this device. Use a 3–64 character username
            (letters, numbers, dots, underscores, or hyphens) and a password of at least 12 characters.
          </p>
        )}

        <form onSubmit={handleSubmit} className="space-y-4">
          <div>
            <label
              htmlFor="username"
              className="block text-sm font-medium mb-1.5"
            >
              Username
            </label>
            <input
              id="username"
              name="username"
              type="text"
              required
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              className="ui-field w-full"
              placeholder="Enter username"
              disabled={isLoading}
            />
          </div>

          <div>
            <label
              htmlFor="password"
              className="block text-sm font-medium mb-1.5"
            >
              Password
            </label>
            <input
              id="password"
              name="password"
              type="password"
              minLength={setupRequired ? 12 : undefined}
              autoComplete={setupRequired ? 'new-password' : 'current-password'}
              required
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              className="ui-field w-full"
              placeholder="Enter password"
              disabled={isLoading}
            />
          </div>

          {error && (
            <div
              role="alert"
              className="text-xs rounded-lg border border-[color-mix(in_srgb,var(--ui-danger)_40%,transparent)] bg-[var(--ui-danger-soft)] text-[var(--ui-danger-fg)] px-3 py-2"
            >
              {error}
            </div>
          )}

          <Button
            type="submit"
            variant="primary"
            disabled={isLoading || checkingSetup}
            className="w-full justify-center"
          >
            {checkingSetup ? 'Checking configuration…' : isLoading ? 'Signing in…' : setupRequired ? 'Create Account & Sign In' : 'Sign In'}
          </Button>
        </form>
      </Card>
    </div>
  );
}
