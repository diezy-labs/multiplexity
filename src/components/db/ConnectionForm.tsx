'use client';
import Select from '@/components/Select';
import { Button } from '@/components/ui';

import { useState, useEffect, useCallback } from 'react';
import {
  DEFAULT_PORTS,
  DB_TYPE_LABELS,
  validateConnectionForm,
  getDefaultPort,
} from './connection-form-utils';
import type {
  DatabaseType,
  VMOption,
  ConnectionFormData,
  ConnectionFormInitialData,
  FieldErrors,
} from './connection-form-utils';

export type { DatabaseType, VMOption, ConnectionFormData, ConnectionFormInitialData, FieldErrors };
export { validateConnectionForm, getDefaultPort };

export interface ConnectionFormProps {
  vms?: VMOption[];
  onSubmit: (data: ConnectionFormData) => void | Promise<void>;
  initialData?: ConnectionFormInitialData;
  onCancel?: () => void;
}

export default function ConnectionForm({
  onSubmit,
  initialData,
  onCancel,
}: ConnectionFormProps) {
  const isEditMode = !!initialData;

  const [dbType, setDbType] = useState<DatabaseType>(initialData?.dbType ?? 'mysql');
  const [host, setHost] = useState(initialData?.host ?? 'localhost');
  const [port, setPort] = useState(String(initialData?.port ?? DEFAULT_PORTS['mysql']));
  const [username, setUsername] = useState(initialData?.username ?? '');
  const [password, setPassword] = useState('');
  const [sslMode, setSslMode] = useState(initialData?.sslMode ?? '');
  const [readOnly, setReadOnly] = useState(initialData?.readOnly ?? true);
  const [environment, setEnvironment] = useState(initialData?.environment ?? '');
  const [errors, setErrors] = useState<FieldErrors>({});
  const [isSubmitting, setIsSubmitting] = useState(false);

  const handleDbTypeChange = useCallback((newType: DatabaseType) => {
    setDbType(newType);
    const currentPort = parseInt(port, 10);
    const isDefaultPort = Object.values(DEFAULT_PORTS).includes(currentPort);
    if (!port || isNaN(currentPort) || isDefaultPort) {
      setPort(String(DEFAULT_PORTS[newType]));
    }
  }, [port]);

  useEffect(() => {
    if (initialData) {
      setDbType(initialData.dbType);
      setHost(initialData.host);
      setPort(String(initialData.port));
      setUsername(initialData.username);
      setPassword('');
      setSslMode(initialData.sslMode ?? '');
      setReadOnly(initialData.readOnly ?? true);
      setEnvironment(initialData.environment ?? '');
      setErrors({});
    }
  }, [initialData]);

  function handleSubmit(e: React.FormEvent) {
    e.preventDefault();

    const validationErrors = validateConnectionForm(
      { dbType, host, port, username, password },
      isEditMode
    );

    if (Object.keys(validationErrors).length > 0) {
      setErrors(validationErrors);
      return;
    }

    setErrors({});
    setIsSubmitting(true);

    const formData: ConnectionFormData = {
      dbType,
      host: host.trim(),
      port: parseInt(port, 10),
      username: username.trim(),
      password,
      sslMode,
      readOnly,
      environment: environment.trim(),
    };

    const result = onSubmit(formData);
    if (result && typeof result.then === 'function') {
      result
        .then(() => setIsSubmitting(false))
        .catch(() => setIsSubmitting(false));
    } else {
      setIsSubmitting(false);
    }
  }

  return (
    <form onSubmit={handleSubmit} className="space-y-4" data-testid="connection-form">
      <div>
        <label
          htmlFor="db-type"
          className="block text-sm font-medium mb-1"
        >
          Database Type
        </label>
        <Select
          id="db-type"
          value={dbType}
          onChange={(e) => {
            handleDbTypeChange(e.target.value as DatabaseType);
            if (errors.dbType) setErrors((prev) => ({ ...prev, dbType: undefined }));
          }}
          disabled={isSubmitting}
          className="ui-field w-full disabled:opacity-50"
          aria-invalid={!!errors.dbType}
          aria-describedby={errors.dbType ? 'db-type-error' : undefined}
        >
          {(Object.keys(DB_TYPE_LABELS) as DatabaseType[]).map((type) => (
            <option key={type} value={type}>
              {DB_TYPE_LABELS[type]}
            </option>
          ))}
        </Select>
        {errors.dbType && (
          <p id="db-type-error" className="mt-1 text-sm text-[var(--ui-danger-fg)]" role="alert">
            {errors.dbType}
          </p>
        )}
      </div>

      <div>
        <label
          htmlFor="db-host"
          className="block text-sm font-medium mb-1"
        >
          Host
        </label>
        <input
          id="db-host"
          type="text"
          value={host}
          onChange={(e) => {
            setHost(e.target.value);
            if (errors.host) setErrors((prev) => ({ ...prev, host: undefined }));
          }}
          disabled={isSubmitting}
          placeholder="localhost"
          className="ui-field w-full disabled:opacity-50"
          aria-invalid={!!errors.host}
          aria-describedby={errors.host ? 'db-host-error' : undefined}
        />
        {errors.host && (
          <p id="db-host-error" className="mt-1 text-sm text-[var(--ui-danger-fg)]" role="alert">
            {errors.host}
          </p>
        )}
      </div>

      <div>
        <label
          htmlFor="db-port"
          className="block text-sm font-medium mb-1"
        >
          Port
        </label>
        <input
          id="db-port"
          type="number"
          min="1"
          max="65535"
          value={port}
          onChange={(e) => {
            setPort(e.target.value);
            if (errors.port) setErrors((prev) => ({ ...prev, port: undefined }));
          }}
          disabled={isSubmitting}
          placeholder="3306"
          className="ui-field w-full disabled:opacity-50"
          aria-invalid={!!errors.port}
          aria-describedby={errors.port ? 'db-port-error' : undefined}
        />
        {errors.port && (
          <p id="db-port-error" className="mt-1 text-sm text-[var(--ui-danger-fg)]" role="alert">
            {errors.port}
          </p>
        )}
      </div>

      <div>
        <label
          htmlFor="db-username"
          className="block text-sm font-medium mb-1"
        >
          Username
        </label>
        <input
          id="db-username"
          type="text"
          value={username}
          onChange={(e) => {
            setUsername(e.target.value);
            if (errors.username) setErrors((prev) => ({ ...prev, username: undefined }));
          }}
          disabled={isSubmitting}
          placeholder="e.g. root"
          className="ui-field w-full disabled:opacity-50"
          aria-invalid={!!errors.username}
          aria-describedby={errors.username ? 'db-username-error' : undefined}
        />
        {errors.username && (
          <p id="db-username-error" className="mt-1 text-sm text-[var(--ui-danger-fg)]" role="alert">
            {errors.username}
          </p>
        )}
      </div>

      <div>
        <label
          htmlFor="db-password"
          className="block text-sm font-medium mb-1"
        >
          Password
          {isEditMode && (
            <span className="text-[var(--ui-text-muted)] ml-1">(leave blank to keep current)</span>
          )}
        </label>
        <input
          id="db-password"
          type="password"
          value={password}
          onChange={(e) => {
            setPassword(e.target.value);
            if (errors.password) setErrors((prev) => ({ ...prev, password: undefined }));
          }}
          disabled={isSubmitting}
          placeholder={isEditMode ? '••••••••' : 'Enter password'}
          className="ui-field w-full disabled:opacity-50"
          aria-invalid={!!errors.password}
          aria-describedby={errors.password ? 'db-password-error' : undefined}
        />
        {errors.password && (
          <p id="db-password-error" className="mt-1 text-sm text-[var(--ui-danger-fg)]" role="alert">
            {errors.password}
          </p>
        )}
      </div>

      <div>
        <label htmlFor="db-ssl-mode" className="block text-sm font-medium mb-1">
          TLS / SSL Mode
        </label>
        <Select
          id="db-ssl-mode"
          value={sslMode}
          onChange={(e) => setSslMode(e.target.value)}
          disabled={isSubmitting}
          className="ui-field w-full disabled:opacity-50"
        >
          <option value="">Default (driver standard)</option>
          <option value="disable">Disable</option>
          <option value="prefer">Prefer TLS</option>
          <option value="require">Require TLS</option>
          <option value="verify-ca">Verify CA</option>
          <option value="verify-full">Verify Full Hostname</option>
        </Select>
      </div>

      <div>
        <label htmlFor="db-environment" className="block text-sm font-medium mb-1">
          Environment
        </label>
        <input
          id="db-environment"
          value={environment}
          onChange={(e) => setEnvironment(e.target.value)}
          disabled={isSubmitting}
          placeholder="e.g. staging (writes are blocked when empty or production)"
          className="ui-field w-full disabled:opacity-50"
        />
      </div>

      <label className="inline-flex items-center gap-2 text-sm cursor-pointer select-none">
        <input
          type="checkbox"
          className="ui-checkbox ui-checkbox-sm"
          checked={!readOnly}
          onChange={(e) => setReadOnly(!e.target.checked)}
          disabled={isSubmitting}
        />
        <span className="font-medium">Allow writes &amp; DDL</span>
        <span className="text-[var(--ui-text-muted)]">(non-production only; recorded in Activity)</span>
      </label>

      <div className="flex gap-2 justify-end pt-2">
        {onCancel && (
          <Button
            type="button"
            onClick={onCancel}
            disabled={isSubmitting}
          >
            Cancel
          </Button>
        )}
        <Button
          type="submit"
          variant="primary"
          disabled={isSubmitting}
        >
          {isSubmitting
            ? isEditMode
              ? 'Saving...'
              : 'Adding...'
            : isEditMode
              ? 'Save Changes'
              : 'Add Connection'}
        </Button>
      </div>
    </form>
  );
}
