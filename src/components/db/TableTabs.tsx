'use client';

import { useCallback } from 'react';
import { AppIcon } from '@/components/ui';
import QueryResults from './QueryResults';
import type { QueryResult } from './query-results-utils';

export interface TableTab {
  id: string; // unique key: connId.dbName.tableName or query.N
  connId: string;
  dbName: string;
  tableName: string;
  result: QueryResult | null;
  error: string | null;
  isLoading: boolean;
}

export interface TableTabsProps {
  tabs: TableTab[];
  activeTabId: string | null;
  onSelectTab: (tabId: string) => void;
  onCloseTab: (tabId: string) => void;
  onRefreshTab: (tab: TableTab) => void;
  onExport: (tab: TableTab) => void;
  onCopyQuery?: (sql: string) => void;
  onExecuteUpdate?: (sql: string) => void;
}

export default function TableTabs({
  tabs,
  activeTabId,
  onSelectTab,
  onCloseTab,
  onRefreshTab,
  onExport,
  onCopyQuery,
  onExecuteUpdate,
}: TableTabsProps) {
  const activeTab = tabs.find((t) => t.id === activeTabId) ?? null;

  const handleExport = useCallback(() => {
    if (activeTab) {
      onExport(activeTab);
    }
  }, [activeTab, onExport]);

  if (tabs.length === 0) {
    return (
      <div
        data-testid="table-tabs-empty"
        className="flex items-center justify-center h-[150px] text-[var(--ui-text-muted)] border border-[var(--ui-border)] rounded-xl"
      >
        <p className="text-sm">Double-click a table to view its data here.</p>
      </div>
    );
  }

  return (
    <div className="flex flex-col h-full min-h-0" data-testid="table-tabs">
      {/* Tab bar */}
      <div role="tablist" aria-label="Database table tabs" className="flex items-center border-b border-[var(--ui-border)] overflow-x-auto flex-shrink-0 bg-[var(--ui-surface-subtle)] rounded-t-xl">
        {tabs.map((tab) => {
          const isActive = tab.id === activeTabId;
          return (
            <div
              key={tab.id}
              className={`group flex items-center gap-1 pr-1.5 border-b-2 whitespace-nowrap transition-colors ${
                isActive
                  ? 'border-[var(--ui-accent)] text-[var(--ui-accent)] bg-[var(--ui-surface)]'
                  : 'border-transparent text-[var(--ui-text-muted)] hover:text-[var(--ui-text)] hover:bg-[var(--ui-hover)]'
              }`}
            >
              <button
                type="button"
                role="tab"
                aria-selected={isActive}
                onClick={() => onSelectTab(tab.id)}
                title={`${tab.dbName}.${tab.tableName}`}
                data-testid={`table-tab-${tab.id}`}
                className="flex items-center gap-1.5 pl-3 py-2 text-xs font-medium cursor-pointer select-none"
              >
                <AppIcon name="file" size={14} className="shrink-0 opacity-75" />
                <span className="max-w-[120px] truncate">{tab.tableName}</span>
                <span className="text-xs text-[var(--ui-text-muted)] ml-0.5">
                  ({tab.dbName})
                </span>
                {tab.isLoading && (
                  <svg
                    className="animate-spin size-3 text-[var(--ui-text-muted)] ml-1 flex-shrink-0"
                    xmlns="http://www.w3.org/2000/svg"
                    fill="none"
                    viewBox="0 0 24 24"
                    aria-hidden="true"
                  >
                    <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
                    <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z" />
                  </svg>
                )}
              </button>
              {/* Close button */}
              <button
                type="button"
                onClick={() => onCloseTab(tab.id)}
                className={`p-1 rounded hover:bg-[var(--ui-hover)] transition-opacity flex-shrink-0 focus-visible:opacity-100 ${
                  isActive ? 'opacity-100' : 'opacity-60 group-hover:opacity-100'
                }`}
                aria-label={`Close ${tab.tableName}`}
                data-testid={`close-tab-${tab.id}`}
              >
                <AppIcon name="x-small" size={12} />
              </button>
            </div>
          );
        })}

        {/* Refresh button for active tab */}
        {activeTab && (
          <button
            type="button"
            onClick={() => onRefreshTab(activeTab)}
            className="ml-auto mr-2 icon-action text-[var(--ui-text-muted)] flex-shrink-0"
            aria-label="Refresh table data"
            title="Refresh"
            data-testid="refresh-tab-btn"
          >
            <AppIcon name="reload" size={14} />
          </button>
        )}
      </div>

      {/* Active tab content */}
      <div className="flex-1 overflow-auto min-h-0">
        {activeTab && (
          <div className="h-full overflow-auto">
            <QueryResults
              result={activeTab.result}
              error={activeTab.error}
              isLoading={activeTab.isLoading}
              onExport={handleExport}
              onCopyQuery={onCopyQuery}
              onExecuteUpdate={onExecuteUpdate}
              tableName={activeTab.dbName !== 'Query' ? `\`${activeTab.dbName}\`.\`${activeTab.tableName}\`` : undefined}
            />
          </div>
        )}
      </div>
    </div>
  );
}
