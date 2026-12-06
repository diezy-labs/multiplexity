'use client';

import { useState, useCallback, useEffect, useRef } from 'react';
import Select from '@/components/Select';
import { AppIcon } from '@/components/ui';
import Terminal from './Terminal';
import { getTabDisplayTitle, type TerminalTab } from './terminal-utils';

export { getTabDisplayTitle };
export type { TerminalTab };

interface TerminalPanelProps {
  tabs: TerminalTab[];
  activeTabId?: string | null;
  onCloseTab: (tabId: string) => void;
  isSplit?: boolean;
  splitTabId?: string | null;
  focusedPane?: 'left' | 'right';
  onFocusPane?: (pane: 'left' | 'right') => void;
  onSelectTabForPane?: (pane: 'left' | 'right', tabId: string) => void;
}

export default function TerminalPanel({
  tabs,
  activeTabId: externalActiveTabId,
  onCloseTab,
  isSplit = false,
  splitTabId = null,
  focusedPane = 'left',
  onFocusPane,
  onSelectTabForPane,
}: TerminalPanelProps) {
  const [internalActiveTabId, setInternalActiveTabId] = useState<string | null>(
    tabs.length > 0 ? tabs[tabs.length - 1].id : null
  );

  const activeTabId = externalActiveTabId !== undefined ? externalActiveTabId : internalActiveTabId;
  const prevTabCountRef = useRef(tabs.length);

  useEffect(() => {
    if (tabs.length > prevTabCountRef.current && tabs.length > 0) {
      setInternalActiveTabId(tabs[tabs.length - 1].id);
    } else if (tabs.length > 0 && !tabs.find((t) => t.id === internalActiveTabId)) {
      setInternalActiveTabId(tabs[tabs.length - 1].id);
    } else if (tabs.length === 0) {
      setInternalActiveTabId(null);
    }
    prevTabCountRef.current = tabs.length;
  }, [tabs, internalActiveTabId]);

  const handleCloseTab = useCallback(
    (tabId: string) => {
      onCloseTab(tabId);
    },
    [onCloseTab]
  );

  if (tabs.length === 0) {
    return (
      <div className="flex flex-col items-center justify-center h-full bg-[#0c0c0d] text-[#a1a1aa] p-8">
        <AppIcon name="command-line" size={40} className="mb-3 opacity-50" />
        <p className="text-sm">Select an SSH host and click Connect Terminal to start a session.</p>
      </div>
    );
  }

  return (
    <div className="flex flex-col h-full border-t border-[var(--ui-border)] bg-[#0c0c0d]">
      {/* Tab bar - only show if not externally controlled */}
      {externalActiveTabId === undefined && (
        <div className="flex items-center bg-[#141416] border-b border-[var(--ui-border)] overflow-x-auto">
          {tabs.map((tab) => (
            <div
              key={tab.id}
              className={`flex items-center gap-2 px-4 py-2 text-sm cursor-pointer border-r border-[var(--ui-border)] min-w-0 ${
                activeTabId === tab.id
                  ? 'bg-[#0c0c0d] text-[#f5f5f5] border-b-2 border-b-[var(--ui-accent)]'
                  : 'text-[#a1a1aa] hover:text-[#f5f5f5] hover:bg-white/5'
              }`}
              onClick={() => setInternalActiveTabId(tab.id)}
            >
              <AppIcon name="command-line" size={14} className="shrink-0" />
              <span className="truncate max-w-[140px]">{getTabDisplayTitle(tab, tabs)}</span>
              <button
                onClick={(e) => {
                  e.stopPropagation();
                  handleCloseTab(tab.id);
                }}
                className="ml-1 text-[#a1a1aa] hover:text-[#f5f5f5] shrink-0"
                aria-label={`Close terminal for ${tab.vmLabel}`}
              >
                <AppIcon name="x" size={13} />
              </button>
            </div>
          ))}
        </div>
      )}

      {/* Terminal content area */}
      <div className={`flex-1 relative ${isSplit ? 'grid grid-cols-1 md:grid-cols-2 h-full gap-1.5 p-1.5 bg-[#09090b] overflow-hidden' : 'h-full'}`}>
        {tabs.map((tab) => {
          const isLeftActive = activeTabId === tab.id;
          const isRightActive = isSplit && splitTabId === tab.id;
          const isVisible = isSplit ? (isLeftActive || isRightActive) : isLeftActive;

          return (
            <div
              key={tab.id}
              onClick={() => {
                if (isSplit && onFocusPane) {
                  onFocusPane(isLeftActive ? 'left' : 'right');
                }
              }}
              className={`h-full ${isVisible ? 'flex flex-col min-h-0' : 'hidden'} ${
                isSplit
                  ? `relative rounded-md border overflow-hidden ${
                      (isLeftActive && focusedPane === 'left') || (isRightActive && focusedPane === 'right')
                        ? 'border-[var(--ui-accent)] shadow-sm'
                        : 'border-[#27272a]'
                    }`
                  : ''
              }`}
            >
              {/* Split pane header banner */}
              {isSplit && isVisible && (
                <div className="flex items-center justify-between px-2.5 py-1 bg-[#141416] border-b border-[#27272a] text-xs text-[#d4d4d8] shrink-0 select-none">
                  <div className="flex items-center gap-2 truncate">
                    <span
                      className={`inline-flex items-center px-1.5 py-0.5 rounded text-[11px] font-mono font-semibold ${
                        isLeftActive
                          ? 'bg-[var(--ui-info-soft)] text-[var(--ui-info-fg)] border border-[color-mix(in_srgb,var(--ui-info)_35%,transparent)]'
                          : 'bg-[var(--ui-success-soft)] text-[var(--ui-success-fg)] border border-[color-mix(in_srgb,var(--ui-success)_35%,transparent)]'
                      }`}
                    >
                      {isLeftActive ? 'Pane 1 (Left)' : 'Pane 2 (Right)'}
                    </span>
                    <span className="font-medium text-[#f5f5f5] truncate">
                      {getTabDisplayTitle(tab, tabs)}
                    </span>
                  </div>

                  <div className="flex items-center gap-1.5">
                    {tabs.length > 1 && onSelectTabForPane && (
                      <Select
                        value={tab.id}
                        onChange={(e) => onSelectTabForPane(isLeftActive ? 'left' : 'right', e.target.value)}
                        className="!h-7 text-[11px]"
                        title="Switch tab in this pane"
                      >
                        {tabs.map((t) => (
                          <option key={t.id} value={t.id}>
                            {getTabDisplayTitle(t, tabs)}
                          </option>
                        ))}
                      </Select>
                    )}

                    <button
                      onClick={(e) => {
                        e.stopPropagation();
                        onCloseTab(tab.id);
                      }}
                      className="text-[#a1a1aa] hover:text-red-400 p-1 rounded hover:bg-white/10 transition-colors"
                      title="Close this tab"
                      aria-label={`Close tab ${tab.vmLabel}`}
                    >
                      <AppIcon name="x" size={14} />
                    </button>
                  </div>
                </div>
              )}

              {/* Terminal view */}
              <div className="flex-1 relative min-h-0">
                <Terminal
                  vmId={tab.vmId}
                  vmLabel={tab.vmLabel}
                  isActive={isVisible}
                  onClose={() => handleCloseTab(tab.id)}
                  pendingCommand={tab.pendingCommand}
                />
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
