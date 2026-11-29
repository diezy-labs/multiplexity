'use client';

import { useState } from 'react';
import { Badge, Button } from '@/components/ui';
import {
  getStatusIndicator,
  getAvailableActions,
  formatDbType,
} from './connection-list-utils';
import type { ConnectionItem } from './connection-list-utils';

export type { ConnectionItem };

export interface ConnectionListProps {
  connections: ConnectionItem[];
  onConnect: (id: string) => void;
  onDisconnect: (id: string) => void;
  onEdit: (id: string) => void;
  onDelete: (id: string) => void;
}

export default function ConnectionList({
  connections,
  onConnect,
  onDisconnect,
  onEdit,
  onDelete,
}: ConnectionListProps) {
  const [deleteConfirmId, setDeleteConfirmId] = useState<string | null>(null);

  function handleDeleteClick(id: string) {
    setDeleteConfirmId(id);
  }

  function handleConfirmDelete() {
    if (deleteConfirmId) {
      onDelete(deleteConfirmId);
      setDeleteConfirmId(null);
    }
  }

  function handleCancelDelete() {
    setDeleteConfirmId(null);
  }

  if (connections.length === 0) {
    return (
      <div
        data-testid="connection-list-empty"
        className="text-center py-8 text-[var(--ui-text-muted)]"
      >
        <svg
          className="mx-auto h-12 w-12 opacity-60 mb-3"
          fill="none"
          viewBox="0 0 24 24"
          stroke="currentColor"
          aria-hidden="true"
        >
          <path
            strokeLinecap="round"
            strokeLinejoin="round"
            strokeWidth={1.5}
            d="M20 13V6a2 2 0 00-2-2H6a2 2 0 00-2 2v7m16 0v5a2 2 0 01-2 2H6a2 2 0 01-2-2v-5m16 0h-2.586a1 1 0 00-.707.293l-2.414 2.414a1 1 0 01-.707.293h-3.172a1 1 0 01-.707-.293l-2.414-2.414A1 1 0 006.586 13H4"
          />
        </svg>
        <p className="text-sm font-medium">No database connections</p>
        <p className="text-xs mt-1">Add a connection to get started.</p>
      </div>
    );
  }

  return (
    <div data-testid="connection-list" className="space-y-2">
      {connections.map((connection) => {
        const indicator = getStatusIndicator(connection.status);
        const actions = getAvailableActions(connection.status);

        return (
          <div
            key={connection.id}
            data-testid={`connection-item-${connection.id}`}
            className="p-3 bg-[var(--ui-surface-muted)] border border-[var(--ui-border)] rounded-xl"
          >
            {/* Connection info */}
            <div className="flex items-center justify-between mb-2">
              <div className="flex items-center gap-2 min-w-0">
                <span
                  data-testid={`status-dot-${connection.id}`}
                  className={`inline-block w-2.5 h-2.5 rounded-full flex-shrink-0 ${indicator.dotClass}`}
                  title={indicator.label}
                  aria-label={`Status: ${indicator.label}`}
                />
                <span className="text-sm font-medium truncate">
                  {connection.label || `${connection.host}:${connection.port}`}
                </span>
                <Badge className="flex-shrink-0">
                  {formatDbType(connection.dbType)}
                </Badge>
              </div>
              <span className="text-xs text-[var(--ui-text-muted)] flex-shrink-0 ml-2">
                {indicator.label}
              </span>
            </div>

            {/* Connection details */}
            <div className="text-xs text-[var(--ui-text-muted)] mb-2">
              <span>{connection.username}@{connection.host}:{connection.port}</span>
            </div>

            {/* Actions */}
            <div className="flex gap-2">
              {actions.canConnect && (
                <button
                  type="button"
                  onClick={() => onConnect(connection.id)}
                  data-testid={`connect-btn-${connection.id}`}
                  className="px-2.5 py-1 text-xs font-medium text-[var(--ui-success-fg)] bg-[var(--ui-success-soft)] border border-[color-mix(in_srgb,var(--ui-success-fg)_25%,transparent)] rounded-lg transition-colors"
                >
                  Connect
                </button>
              )}
              {actions.canDisconnect && (
                <button
                  type="button"
                  onClick={() => onDisconnect(connection.id)}
                  data-testid={`disconnect-btn-${connection.id}`}
                  className="px-2.5 py-1 text-xs font-medium text-[var(--ui-warning-fg)] bg-[var(--ui-warning-soft)] border border-[color-mix(in_srgb,var(--ui-warning)_25%,transparent)] rounded-lg transition-colors"
                >
                  Disconnect
                </button>
              )}
              <button
                type="button"
                onClick={() => onEdit(connection.id)}
                data-testid={`edit-btn-${connection.id}`}
                className="px-2.5 py-1 text-xs font-medium bg-[var(--ui-surface)] hover:bg-[var(--ui-hover)] border border-[var(--ui-border)] rounded-lg transition-colors"
              >
                Edit
              </button>
              <button
                type="button"
                onClick={() => handleDeleteClick(connection.id)}
                data-testid={`delete-btn-${connection.id}`}
                className="px-2.5 py-1 text-xs font-medium text-[var(--ui-danger-fg)] bg-[var(--ui-danger-soft)] border border-[color-mix(in_srgb,var(--ui-danger)_25%,transparent)] rounded-lg transition-colors"
              >
                Delete
              </button>
            </div>
          </div>
        );
      })}

      {/* Delete Confirmation Dialog */}
      {deleteConfirmId && (
        <div
          data-testid="delete-confirm-dialog"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-[2px]"
          role="dialog"
          aria-modal="true"
          aria-labelledby="delete-dialog-title"
        >
          <div className="ui-dialog rounded-2xl p-6 max-w-sm mx-4 w-full">
            <h3
              id="delete-dialog-title"
              className="text-lg font-semibold mb-2"
            >
              Delete Connection
            </h3>
            <p className="text-sm text-[var(--ui-text-muted)] mb-4">
              Are you sure you want to delete this connection? This will remove the connection
              configuration, stored credentials, and all associated query history. This action
              cannot be undone.
            </p>
            <div className="flex gap-3 justify-end">
              <Button
                type="button"
                onClick={handleCancelDelete}
                data-testid="delete-cancel-btn"
              >
                Cancel
              </Button>
              <Button
                type="button"
                variant="danger"
                onClick={handleConfirmDelete}
                data-testid="delete-confirm-btn"
              >
                Delete
              </Button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
