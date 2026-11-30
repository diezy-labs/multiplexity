'use client';

import { useState } from 'react';
import { AppIcon } from '@/components/ui';
import Select from '@/components/Select';
import {
  getTableNodeKey,
  formatColumnType,
  isDatabaseAccessDenied,
  getChevron,
  getDistinctSchemas,
  normalizeTableEntries,
} from './database-tree-utils';
import type { ColumnInfo, TableEntry } from './database-tree-utils';

export type { ColumnInfo, TableEntry };

export interface DatabaseTreeViewProps {
  databases: string[];
  tables: Record<string, (string | TableEntry)[]>;
  tableStructure: Record<string, ColumnInfo[]>;
  accessDenied: string[];
  onExpandDatabase: (dbName: string) => void;
  onExpandTable: (dbName: string, tableName: string, schemaName?: string) => void;
  onPreviewTable?: (dbName: string, tableName: string, schemaName?: string) => void;
  isLoading?: Record<string, boolean>;
}

export default function DatabaseTreeView({
  databases,
  tables,
  tableStructure,
  accessDenied,
  onExpandDatabase,
  onExpandTable,
  onPreviewTable,
  isLoading = {},
}: DatabaseTreeViewProps) {
  const [expandedDatabases, setExpandedDatabases] = useState<Set<string>>(new Set());
  const [expandedTables, setExpandedTables] = useState<Set<string>>(new Set());
  const [schemaFilters, setSchemaFilters] = useState<Record<string, string>>({});

  function handleToggleDatabase(dbName: string) {
    setExpandedDatabases((prev) => {
      const next = new Set(prev);
      if (next.has(dbName)) {
        next.delete(dbName);
      } else {
        next.add(dbName);
        onExpandDatabase(dbName);
      }
      return next;
    });
  }

  function handleToggleTable(dbName: string, tableName: string, schemaName?: string) {
    const qualifiedName = schemaName ? `${schemaName}.${tableName}` : tableName;
    const key = getTableNodeKey(dbName, qualifiedName);
    setExpandedTables((prev) => {
      const next = new Set(prev);
      if (next.has(key)) {
        next.delete(key);
      } else {
        next.add(key);
        onExpandTable(dbName, tableName, schemaName);
      }
      return next;
    });
  }

  if (databases.length === 0) {
    return (
      <div
        data-testid="tree-empty"
        className="text-center py-6 text-[var(--ui-text-muted)]"
      >
        <AppIcon name="database" size={32} className="mx-auto mb-2 opacity-60" />
        <p className="text-sm">No databases available.</p>
        <p className="text-xs mt-1">Connect to a server to browse databases.</p>
      </div>
    );
  }

  return (
    <div data-testid="database-tree" className="text-sm" role="tree">
      <ul className="space-y-0.5" role="group">
        {databases.map((dbName) => {
          const isAccessDenied = isDatabaseAccessDenied(dbName, accessDenied);
          const isExpanded = expandedDatabases.has(dbName);
          const isDbLoading = isLoading[dbName] ?? false;
          const rawEntries = normalizeTableEntries(tables[dbName] ?? []);
          const distinctSchemas = getDistinctSchemas(rawEntries);
          const selectedSchema = schemaFilters[dbName] || 'all';
          const dbTables = selectedSchema === 'all'
            ? rawEntries
            : rawEntries.filter((t) => t.schema === selectedSchema);

          return (
            <li key={dbName} role="treeitem" aria-expanded={isExpanded}>
              {/* Database node */}
              <button
                type="button"
                onClick={() => handleToggleDatabase(dbName)}
                data-testid={`db-node-${dbName}`}
                className="w-full flex items-center gap-1.5 px-2 py-1 rounded-lg hover:bg-[var(--ui-hover)] transition-colors text-left"
                aria-label={`Database: ${dbName}${isAccessDenied ? ' (Access denied)' : ''}`}
                disabled={isAccessDenied}
              >
                {!isAccessDenied && (
                  <span className="text-[10px] text-[var(--ui-text-muted)] w-3 flex-shrink-0">
                    {getChevron(isExpanded)}
                  </span>
                )}
                {isAccessDenied && (
                  <AppIcon name="lock" size={12} className="w-3 flex-shrink-0 text-[var(--ui-danger-fg)]" />
                )}
                <AppIcon name="folder" size={14} className="flex-shrink-0 text-[var(--ui-text-muted)]" />
                <span className={`truncate ${isAccessDenied ? 'text-[var(--ui-text-muted)]' : ''}`}>
                  {dbName}
                </span>
                {isAccessDenied && (
                  <span
                    data-testid={`access-denied-${dbName}`}
                    className="ml-auto text-xs text-[var(--ui-danger-fg)] flex-shrink-0"
                  >
                    Access denied
                  </span>
                )}
                {isDbLoading && (
                  <span className="ml-auto flex-shrink-0">
                    <LoadingSpinner />
                  </span>
                )}
              </button>

              {/* Tables list */}
              {isExpanded && !isAccessDenied && (
                <ul className="ml-4 mt-0.5 space-y-0.5 overflow-x-hidden" role="group">
                  {distinctSchemas.length > 0 && (
                    <li className="px-1 pb-1">
                      <Select
                        aria-label={`Schema filter for ${dbName}`}
                        className="w-full ui-field-sm"
                        value={selectedSchema}
                        onChange={(e) => setSchemaFilters((prev) => ({ ...prev, [dbName]: e.target.value }))}
                      >
                        <option value="all">All schemas ({distinctSchemas.length})</option>
                        {distinctSchemas.map((schemaName) => (
                          <option key={schemaName} value={schemaName}>{schemaName}</option>
                        ))}
                      </Select>
                    </li>
                  )}
                  {dbTables.length === 0 && !isDbLoading && (
                    <li className="px-2 py-1 text-xs text-[var(--ui-text-muted)] italic">
                      No tables found
                    </li>
                  )}
                  {dbTables.map((entry) => {
                    const tableName = entry.name;
                    const schemaName = entry.schema;
                    const displayName = schemaName && schemaName !== 'public' ? `${schemaName}.${tableName}` : tableName;
                    const tableKey = getTableNodeKey(dbName, schemaName ? `${schemaName}.${tableName}` : tableName);
                    const isTableExpanded = expandedTables.has(tableKey);
                    const isTableLoading = isLoading[tableKey] ?? false;
                    const columns = tableStructure[tableKey] ?? tableStructure[getTableNodeKey(dbName, tableName)] ?? [];

                    return (
                      <li key={tableKey} role="treeitem" aria-expanded={isTableExpanded}>
                        {/* Table node */}
                        <button
                          type="button"
                          onClick={() => handleToggleTable(dbName, tableName, schemaName)}
                          onDoubleClick={(e) => {
                            e.preventDefault();
                            onPreviewTable?.(dbName, tableName, schemaName);
                          }}
                          onContextMenu={(e) => {
                            e.preventDefault();
                            onPreviewTable?.(dbName, tableName, schemaName);
                          }}
                          data-testid={`table-node-${tableKey}`}
                          className="w-full flex items-center gap-1.5 px-2 py-1 rounded-lg hover:bg-[var(--ui-hover)] transition-colors text-left"
                          aria-label={`Table: ${displayName}`}
                        >
                          <span className="text-[10px] text-[var(--ui-text-muted)] w-3 flex-shrink-0">
                            {getChevron(isTableExpanded)}
                          </span>
                          <span className="flex-shrink-0 text-[var(--ui-text-muted)]">
                            <AppIcon name="spreadsheet" size={14} />
                          </span>
                          <span className="truncate">
                            {displayName}
                          </span>
                          {isTableLoading && (
                            <span className="ml-auto flex-shrink-0">
                              <LoadingSpinner />
                            </span>
                          )}
                        </button>

                        {/* Columns list */}
                        {isTableExpanded && (
                          <ul className="ml-4 mt-0.5 space-y-0.5" role="group">
                            {columns.length === 0 && !isTableLoading && (
                              <li className="px-2 py-0.5 text-xs text-[var(--ui-text-muted)] italic">
                                No columns found
                              </li>
                            )}
                            {columns.map((col) => (
                              <li
                                key={`${tableKey}.${col.name}`}
                                data-testid={`column-node-${tableKey}.${col.name}`}
                                className="flex items-center gap-1.5 px-2 py-0.5 text-xs"
                                role="treeitem"
                              >
                                <AppIcon name={col.primaryKey ? 'key' : 'minus-small'} size={12} className="flex-shrink-0 text-[var(--ui-text-muted)]" />
                                <span className="font-medium">
                                  {col.name}
                                </span>
                                <span className="text-[var(--ui-text-muted)]">
                                  {formatColumnType(col.type)}
                                </span>
                                {col.nullable && (
                                  <span className="text-[var(--ui-text-muted)] text-[10px]">
                                    NULL
                                  </span>
                                )}
                                {!col.nullable && (
                                  <span className="text-[var(--ui-warning-fg)] text-[10px]">
                                    NOT NULL
                                  </span>
                                )}
                                {col.defaultValue !== null && (
                                  <span className="text-[var(--ui-accent)] text-[10px] truncate max-w-[100px]" title={`Default: ${col.defaultValue}`}>
                                    ={col.defaultValue}
                                  </span>
                                )}
                              </li>
                            ))}
                          </ul>
                        )}
                      </li>
                    );
                  })}
                </ul>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}

/**
 * Small loading spinner component for inline use.
 */
function LoadingSpinner() {
  return (
    <svg
      className="animate-spin h-3.5 w-3.5 text-[var(--ui-text-muted)]"
      xmlns="http://www.w3.org/2000/svg"
      fill="none"
      viewBox="0 0 24 24"
      aria-hidden="true"
      data-testid="loading-spinner"
    >
      <circle
        className="opacity-25"
        cx="12"
        cy="12"
        r="10"
        stroke="currentColor"
        strokeWidth="4"
      />
      <path
        className="opacity-75"
        fill="currentColor"
        d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z"
      />
    </svg>
  );
}
