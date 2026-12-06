'use client';

import { useState, useRef, useEffect } from 'react';
import { AppIcon, Button, IconButton } from '@/components/ui';

interface SearchPreset {
  id: string;
  label: string;
  description: string;
  icon: Parameters<typeof AppIcon>[0]['name'];
  buildCommand: (keyword: string, logFile: string) => string;
  placeholder: string;
  needsKeyword: boolean;
}

const SEARCH_PRESETS: SearchPreset[] = [
  {
    id: 'grep-keyword',
    label: 'Search Keyword',
    description: 'Search keyword with color highlighting',
    icon: 'search',
    buildCommand: (keyword, logFile) =>
      `grep --color=always -in "${keyword}" ${logFile}`,
    placeholder: 'error|warning|timeout',
    needsKeyword: true,
  },
  {
    id: 'tail-grep',
    label: 'Live Tail + Search',
    description: 'Real-time stream + filter (Ctrl+C to stop)',
    icon: 'activity',
    buildCommand: (keyword, logFile) =>
      `tail -f ${logFile} | grep --color=always --line-buffered -i "${keyword}"`,
    placeholder: 'error|fatal|panic',
    needsKeyword: true,
  },
  {
    id: 'grep-context',
    label: 'Search + Context (±5 lines)',
    description: 'Match with 5 lines before & after',
    icon: 'file',
    buildCommand: (keyword, logFile) =>
      `grep --color=always -in -B5 -A5 "${keyword}" ${logFile}`,
    placeholder: 'exception|stack|trace',
    needsKeyword: true,
  },
  {
    id: 'grep-count',
    label: 'Count Occurrences',
    description: 'Count matching lines',
    icon: 'list-bullet',
    buildCommand: (keyword, logFile) =>
      `grep -ic "${keyword}" ${logFile}`,
    placeholder: 'error|404|500',
    needsKeyword: true,
  },
  {
    id: 'grep-multi',
    label: 'Multiple Keywords (OR)',
    description: 'Search multiple patterns together',
    icon: 'filter',
    buildCommand: (keyword, logFile) =>
      `grep --color=always -inE "${keyword}" ${logFile}`,
    placeholder: 'error|warning|fatal (separate with |)',
    needsKeyword: true,
  },
  {
    id: 'grep-exclude',
    label: 'Exclude Keyword',
    description: 'Show all lines EXCEPT keyword',
    icon: 'x',
    buildCommand: (keyword, logFile) =>
      `grep --color=always -inv "${keyword}" ${logFile}`,
    placeholder: 'DEBUG|INFO|health_check',
    needsKeyword: true,
  },
  {
    id: 'grep-timestamp',
    label: 'Search by Time',
    description: 'Filter entries by timestamp',
    icon: 'clock',
    buildCommand: (keyword, logFile) =>
      `grep --color=always -in "${keyword}" ${logFile}`,
    placeholder: '2026-05-07 10:|15:30',
    needsKeyword: true,
  },
  {
    id: 'grep-errors',
    label: 'Errors Only',
    description: 'Filter ERROR/FATAL/PANIC/CRITICAL',
    icon: 'warning',
    buildCommand: (_keyword, logFile) =>
      `grep --color=always -inE "(error|fatal|panic|critical)" ${logFile}`,
    placeholder: '(automatic)',
    needsKeyword: false,
  },
  {
    id: 'grep-warnings',
    label: 'Warnings Only',
    description: 'Filter WARNING/WARN entries',
    icon: 'warning',
    buildCommand: (_keyword, logFile) =>
      `grep --color=always -inE "(warn|warning)" ${logFile}`,
    placeholder: '(automatic)',
    needsKeyword: false,
  },
  {
    id: 'tail-lines',
    label: 'Last N Lines',
    description: 'Show the last N lines',
    icon: 'file',
    buildCommand: (keyword, logFile) =>
      `tail -n ${keyword || '100'} ${logFile}`,
    placeholder: '100',
    needsKeyword: true,
  },
  {
    id: 'tail-live',
    label: 'Live Tail (All)',
    description: 'Follow all output (Ctrl+C to stop)',
    icon: 'reload',
    buildCommand: (_keyword, logFile) =>
      `tail -f ${logFile}`,
    placeholder: '(automatic)',
    needsKeyword: false,
  },
  {
    id: 'top-errors',
    label: 'Top Errors (Ranking)',
    description: 'Most frequent matching errors',
    icon: 'activity',
    buildCommand: (keyword, logFile) =>
      `grep -i "${keyword || 'error'}" ${logFile} | sort | uniq -c | sort -rn | head -20`,
    placeholder: 'error|fatal',
    needsKeyword: true,
  },
  {
    id: 'grep-http',
    label: 'HTTP Status Codes',
    description: 'Find 4xx and 5xx response codes',
    icon: 'globe',
    buildCommand: (keyword, logFile) =>
      `grep --color=always -inE "\\b(${keyword})\\b" ${logFile}`,
    placeholder: '500|502|503|404',
    needsKeyword: true,
  },
  {
    id: 'cat-file',
    label: 'View File (cat)',
    description: 'Print entire file contents',
    icon: 'eye',
    buildCommand: (_keyword, logFile) =>
      `cat ${logFile}`,
    placeholder: '(automatic)',
    needsKeyword: false,
  },
  {
    id: 'head-file',
    label: 'Head (First N lines)',
    description: 'View first N lines of file',
    icon: 'caret-up',
    buildCommand: (keyword, logFile) =>
      `head -n ${keyword || '50'} ${logFile}`,
    placeholder: '50',
    needsKeyword: true,
  },
  {
    id: 'less-file',
    label: 'Less (Scrollable)',
    description: 'Open scrollable pager (press q to quit)',
    icon: 'file',
    buildCommand: (_keyword, logFile) =>
      `less ${logFile}`,
    placeholder: '(automatic)',
    needsKeyword: false,
  },
  {
    id: 'cd-dir',
    label: 'CD (Change Folder)',
    description: 'Change to folder currently open in file browser',
    icon: 'folder',
    buildCommand: (_keyword, logFile) =>
      `cd ${logFile}`,
    placeholder: '(select folder in file browser)',
    needsKeyword: false,
  },
];

interface DirEntry {
  name: string;
  isDir: boolean;
  path: string;
}

interface TerminalSearchBarProps {
  onExecute: (command: string) => void;
  visible: boolean;
  onToggle: () => void;
  dirEntries: DirEntry[];
  currentDir: string;
  loadingLogs: boolean;
  onNavigate: (dir?: string) => void;
}

export default function TerminalSearchBar({
  onExecute,
  visible,
  onToggle,
  dirEntries,
  currentDir,
  loadingLogs,
  onNavigate,
}: TerminalSearchBarProps) {
  const [selectedPreset, setSelectedPreset] = useState<SearchPreset | null>(null);
  const [keyword, setKeyword] = useState('');
  const [selectedFile, setSelectedFile] = useState('');
  const [showPresets, setShowPresets] = useState(false);
  const [showFileBrowser, setShowFileBrowser] = useState(false);
  const [filter, setFilter] = useState('');
  const dropdownRef = useRef<HTMLDivElement>(null);
  const fileDropdownRef = useRef<HTMLDivElement>(null);
  const keywordInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    function handleClickOutside(event: MouseEvent) {
      if (dropdownRef.current && !dropdownRef.current.contains(event.target as Node)) {
        setShowPresets(false);
      }
      if (fileDropdownRef.current && !fileDropdownRef.current.contains(event.target as Node)) {
        setShowFileBrowser(false);
      }
    }
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  useEffect(() => {
    if (selectedPreset?.needsKeyword && keywordInputRef.current) {
      keywordInputRef.current.focus();
    }
  }, [selectedPreset]);

  const handleSelectPreset = (preset: SearchPreset) => {
    setSelectedPreset(preset);
    setShowPresets(false);
    setKeyword('');
  };

  const handleSelectFile = (entry: DirEntry) => {
    if (entry.isDir) {
      // Navigate into directory
      onNavigate(entry.path);
      setFilter('');
    } else {
      // Select file
      setSelectedFile(entry.path);
      setShowFileBrowser(false);
      setFilter('');
    }
  };

  const handleGoUp = () => {
    const parent = currentDir.split('/').slice(0, -1).join('/') || '/';
    onNavigate(parent);
    setFilter('');
  };

  const handleExecute = () => {
    if (!selectedPreset) return;

    // For cd-dir, use currentDir instead of selectedFile
    if (selectedPreset.id === 'cd-dir') {
      if (!currentDir) return;
      const command = `cd ${currentDir}`;
      onExecute(command);
      return;
    }

    if (!selectedFile) return;
    const command = selectedPreset.buildCommand(keyword, selectedFile);
    onExecute(command);
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Enter' && canExecute) {
      handleExecute();
    }
    if (e.key === 'Escape') {
      onToggle();
    }
  };

  const filteredEntries = filter
    ? dirEntries.filter((e) => e.name.toLowerCase().includes(filter.toLowerCase()))
    : dirEntries;

  // Sort: directories first, then files
  const sortedEntries = [...filteredEntries].sort((a, b) => {
    if (a.isDir && !b.isDir) return -1;
    if (!a.isDir && b.isDir) return 1;
    return a.name.localeCompare(b.name);
  });

  const getFileName = (path: string) => path.split('/').pop() || path;

  const canExecute = selectedPreset && (
    selectedPreset.id === 'cd-dir'
      ? !!currentDir
      : selectedFile && (selectedPreset.needsKeyword ? keyword.trim() : true)
  );

  if (!visible) return null;

  return (
    <div className="bg-[#141416] border-b border-[#27272a] px-3 py-2 text-[#e5e7eb]">
      <div className="flex items-center gap-2 flex-wrap">
        {/* Preset selector */}
        <div className="relative" ref={dropdownRef}>
          <button
            onClick={() => setShowPresets(!showPresets)}
            className="flex items-center gap-2 px-3 py-1.5 text-sm bg-[#1f2024] hover:bg-[#27272a] text-[#f5f5f5] rounded-md border border-[#3f3f46] transition-colors min-w-[180px]"
          >
            <AppIcon name={selectedPreset?.icon || 'search'} size={15} className="text-[var(--ui-accent)] shrink-0" />
            <span className="truncate flex-1 text-left">
              {selectedPreset ? selectedPreset.label : 'Search mode...'}
            </span>
            <AppIcon name="caret-down" size={13} className="shrink-0 opacity-70" />
          </button>

          {showPresets && (
            <div className="ui-menu absolute top-full left-0 mt-1 w-[340px] max-w-[calc(100vw-32px)] max-h-[380px] overflow-y-auto bg-[var(--ui-surface)] border border-[var(--ui-border)] rounded-xl shadow-xl z-50 text-[var(--ui-text)]">
              {SEARCH_PRESETS.map((preset) => (
                <button
                  key={preset.id}
                  onClick={() => handleSelectPreset(preset)}
                  className={`w-full text-left px-3 py-2 hover:bg-[var(--ui-hover)] transition-colors border-b border-[var(--ui-border)] last:border-0 ${
                    selectedPreset?.id === preset.id ? 'bg-[var(--ui-info-soft)]' : ''
                  }`}
                >
                  <div className="flex items-center gap-2.5">
                    <AppIcon name={preset.icon} size={15} className="text-[var(--ui-text-muted)] shrink-0" />
                    <div>
                      <p className="text-sm text-[var(--ui-text)] font-medium">{preset.label}</p>
                      <p className="text-xs text-[var(--ui-text-muted)]">{preset.description}</p>
                    </div>
                  </div>
                </button>
              ))}
            </div>
          )}
        </div>

        {/* File browser */}
        <div className="relative" ref={fileDropdownRef}>
          <button
            onClick={() => setShowFileBrowser(!showFileBrowser)}
            className="flex items-center gap-2 px-3 py-1.5 text-sm bg-[#1f2024] hover:bg-[#27272a] text-[#f5f5f5] rounded-md border border-[#3f3f46] transition-colors min-w-[180px] max-w-[280px]"
          >
            <AppIcon name="file" size={15} className="text-[var(--ui-success-fg)] shrink-0" />
            <span className="truncate flex-1 text-left">
              {selectedFile ? getFileName(selectedFile) : 'Select file...'}
            </span>
            {loadingLogs && (
              <AppIcon name="reload" size={13} className="animate-spin text-[var(--ui-accent)] shrink-0" />
            )}
            <AppIcon name="caret-down" size={13} className="shrink-0 opacity-70" />
          </button>

          {showFileBrowser && (
            <div className="ui-menu absolute top-full left-0 mt-1 w-[420px] max-w-[calc(100vw-32px)] max-h-[380px] bg-[var(--ui-surface)] border border-[var(--ui-border)] rounded-xl shadow-xl z-50 flex flex-col text-[var(--ui-text)]">
              {/* Current path + filter */}
              <div className="p-2 border-b border-[var(--ui-border)] space-y-1.5">
                <div className="flex items-center gap-1.5 text-xs text-[var(--ui-text-muted)] font-mono">
                  <span className="truncate">{currentDir}</span>
                </div>
                <div className="flex items-center gap-1.5">
                  <Button
                    size="sm"
                    onClick={handleGoUp}
                    disabled={currentDir === '/'}
                  >
                    ↑ Up
                  </Button>
                  <input
                    type="text"
                    value={filter}
                    onChange={(e) => setFilter(e.target.value)}
                    placeholder="Filter..."
                    className="ui-field ui-field-sm flex-1"
                    autoFocus
                  />
                </div>
              </div>

              {/* Entries */}
              <div className="overflow-y-auto flex-1">
                {loadingLogs && (
                  <div className="p-3 text-center text-[var(--ui-text-muted)] text-sm flex flex-col items-center gap-1">
                    <AppIcon name="reload" size={16} className="animate-spin text-[var(--ui-accent)]" />
                    Loading...
                  </div>
                )}
                {!loadingLogs && sortedEntries.length === 0 && (
                  <div className="p-3 text-center text-[var(--ui-text-muted)] text-sm">Empty</div>
                )}
                {!loadingLogs && sortedEntries.map((entry) => (
                  <button
                    key={entry.path}
                    onClick={() => handleSelectFile(entry)}
                    className={`w-full text-left px-3 py-1.5 hover:bg-[var(--ui-hover)] transition-colors flex items-center gap-2 border-b border-[var(--ui-border)] last:border-0 ${
                      selectedFile === entry.path ? 'bg-[var(--ui-info-soft)]' : ''
                    }`}
                  >
                    <AppIcon
                      name={entry.isDir ? 'folder' : 'file'}
                      size={15}
                      className={entry.isDir ? 'text-[var(--ui-warning-fg)] shrink-0' : 'text-[var(--ui-text-muted)] shrink-0'}
                    />
                    <span className={`text-sm font-mono truncate ${entry.isDir ? 'text-[var(--ui-warning-fg)] font-medium' : 'text-[var(--ui-text)]'}`}>
                      {entry.name}{entry.isDir ? '/' : ''}
                    </span>
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>

        {/* Keyword input */}
        {selectedPreset?.needsKeyword && (
          <input
            ref={keywordInputRef}
            type="text"
            value={keyword}
            onChange={(e) => setKeyword(e.target.value)}
            onKeyDown={handleKeyDown}
            placeholder={selectedPreset.placeholder}
            className="flex-1 min-w-[130px] px-3 py-1.5 text-sm bg-[#0c0c0d] border border-[#3f3f46] rounded-md text-[#f5f5f5] placeholder-[#71717a] focus:outline-none focus:border-[var(--ui-accent)]"
          />
        )}

        {/* Run */}
        <Button
          size="sm"
          variant="primary"
          leadingIcon={<AppIcon name="play" size={14} />}
          onClick={handleExecute}
          disabled={!canExecute}
        >
          Run
        </Button>

        {/* Close */}
        <IconButton
          icon="x"
          size="sm"
          onClick={onToggle}
          ariaLabel="Close search bar"
        />
      </div>

      {/* Preview */}
      {selectedPreset && (selectedFile || selectedPreset.id === 'cd-dir') && (
        <div className="mt-2">
          <code className="text-xs text-emerald-400 bg-[#0c0c0d] px-2 py-1 rounded block truncate font-mono">
            $ {selectedPreset.id === 'cd-dir' ? `cd ${currentDir}` : selectedPreset.buildCommand(keyword, selectedFile)}
          </code>
        </div>
      )}
    </div>
  );
}
