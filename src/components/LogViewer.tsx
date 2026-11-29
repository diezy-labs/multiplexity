'use client';

import { useState, useEffect, useRef, useCallback } from 'react';
import { io, Socket } from 'socket.io-client';
import Select from '@/components/Select';
import { AppIcon, Button, IconButton } from '@/components/ui';

/**
 * Represents a parsed log entry from a CodeIgniter log file.
 */
interface LogEntry {
  level: 'ERROR' | 'DEBUG' | 'INFO' | 'ALL';
  timestamp: string;
  message: string;
  raw: string;
}

/**
 * Represents a project directory on a VM.
 */
interface LogProject {
  name: string;
  path: string;
  logCount: number;
}

/**
 * Represents a log file in a project.
 */
interface LogFile {
  filename: string;
  date: string;
  size: number;
}

interface LogViewerProps {
  vmId: string;
  vmLabel: string;
  onClose: () => void;
}

/**
 * Returns the text color class for a given log level.
 */
function getLevelColor(level: LogEntry['level']): string {
  switch (level) {
    case 'ERROR':
      return 'text-red-400';
    case 'DEBUG':
      return 'text-[#a1a1aa]';
    case 'INFO':
      return 'text-[var(--ui-info-fg)]';
    case 'ALL':
    default:
      return 'text-[#71717a]';
  }
}

/**
 * Returns a badge style for a given log level.
 */
function getLevelBadgeClass(level: LogEntry['level']): string {
  switch (level) {
    case 'ERROR':
      return 'bg-[var(--ui-danger-bg)] text-[var(--ui-danger-fg)] border-[var(--ui-danger-border)]';
    case 'DEBUG':
      return 'bg-white/5 text-[#a1a1aa] border-[#27272a]';
    case 'INFO':
      return 'bg-[var(--ui-info-bg)] text-[var(--ui-info-fg)] border-[var(--ui-info-border)]';
    case 'ALL':
    default:
      return 'bg-white/5 text-[#71717a] border-[#27272a]';
  }
}

export default function LogViewer({ vmId, vmLabel, onClose }: LogViewerProps) {
  const [projects, setProjects] = useState<LogProject[]>([]);
  const [selectedProject, setSelectedProject] = useState<string>('');
  const [logFiles, setLogFiles] = useState<LogFile[]>([]);
  const [selectedFile, setSelectedFile] = useState<string>('');
  const [logEntries, setLogEntries] = useState<LogEntry[]>([]);
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [isLoadingProjects, setIsLoadingProjects] = useState(true);
  const [isLoadingFiles, setIsLoadingFiles] = useState(false);
  const [isLoadingLogs, setIsLoadingLogs] = useState(false);
  const [error, setError] = useState<string>('');

  const logContainerRef = useRef<HTMLDivElement>(null);
  const socketRef = useRef<Socket | null>(null);
  const autoScrollRef = useRef(true);

  useEffect(() => {
    async function fetchProjects() {
      setIsLoadingProjects(true);
      setError('');
      try {
        const res = await fetch(`/api/vms/${vmId}/projects`);
        if (!res.ok) {
          const data = await res.json().catch(() => ({}));
          throw new Error(data.error || 'Failed to fetch projects');
        }
        const data: LogProject[] = await res.json();
        setProjects(data);
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Failed to fetch projects');
      } finally {
        setIsLoadingProjects(false);
      }
    }
    fetchProjects();
  }, [vmId]);

  useEffect(() => {
    if (!selectedProject) {
      setLogFiles([]);
      setSelectedFile('');
      setLogEntries([]);
      return;
    }

    async function fetchLogFiles() {
      setIsLoadingFiles(true);
      setError('');
      try {
        const res = await fetch(`/api/vms/${vmId}/logs/${selectedProject}`);
        if (!res.ok) {
          const data = await res.json().catch(() => ({}));
          throw new Error(data.error || 'Failed to fetch log files');
        }
        const data: LogFile[] = await res.json();
        setLogFiles(data);
        setSelectedFile('');
        setLogEntries([]);
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Failed to fetch log files');
      } finally {
        setIsLoadingFiles(false);
      }
    }
    fetchLogFiles();
  }, [vmId, selectedProject]);

  useEffect(() => {
    if (!selectedProject || !selectedFile) {
      setLogEntries([]);
      return;
    }

    async function fetchLogContent() {
      setIsLoadingLogs(true);
      setError('');
      try {
        const res = await fetch(`/api/vms/${vmId}/logs/${selectedProject}/${selectedFile}`);
        if (!res.ok) {
          const data = await res.json().catch(() => ({}));
          throw new Error(data.error || 'Failed to read log file');
        }
        const data: LogEntry[] = await res.json();
        setLogEntries(data);
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Failed to read log file');
      } finally {
        setIsLoadingLogs(false);
      }
    }
    fetchLogContent();
  }, [vmId, selectedProject, selectedFile]);

  useEffect(() => {
    if (!selectedProject || !selectedFile) {
      if (socketRef.current) {
        socketRef.current.emit('log:unsubscribe');
        socketRef.current.disconnect();
        socketRef.current = null;
      }
      return;
    }

    const socket = io({
      path: '/api/socketio',
      transports: ['websocket', 'polling'],
    });

    socketRef.current = socket;

    socket.on('connect', () => {
      socket.emit('log:subscribe', vmId, selectedProject, selectedFile);
    });

    socket.on('log:newEntry', (entry: LogEntry) => {
      setLogEntries((prev) => [...prev, entry]);
    });

    socket.on('connect_error', () => {
      // Silently handle streaming fallback; initial log content was fetched via HTTP.
    });

    return () => {
      socket.emit('log:unsubscribe');
      socket.disconnect();
      socketRef.current = null;
    };
  }, [vmId, selectedProject, selectedFile]);

  useEffect(() => {
    if (autoScrollRef.current && logContainerRef.current) {
      logContainerRef.current.scrollTop = logContainerRef.current.scrollHeight;
    }
  }, [logEntries]);

  const handleScroll = useCallback(() => {
    if (!logContainerRef.current) return;
    const { scrollTop, scrollHeight, clientHeight } = logContainerRef.current;
    autoScrollRef.current = scrollHeight - scrollTop - clientHeight < 50;
  }, []);

  const handleSearch = useCallback(async () => {
    if (!selectedProject || !searchQuery.trim()) {
      if (!searchQuery.trim() && selectedFile) {
        try {
          const res = await fetch(`/api/vms/${vmId}/logs/${selectedProject}/${selectedFile}`);
          if (res.ok) {
            const data: LogEntry[] = await res.json();
            setLogEntries(data);
          }
        } catch {
          // Ignore reload error when clearing search
        }
      }
      return;
    }

    setIsLoadingLogs(true);
    setError('');
    try {
      const params = new URLSearchParams({ q: searchQuery.trim() });
      const res = await fetch(`/api/vms/${vmId}/logs/${selectedProject}/search?${params}`);
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error(data.error || 'Search failed');
      }
      const data: LogEntry[] = await res.json();
      setLogEntries(data);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Search failed');
    } finally {
      setIsLoadingLogs(false);
    }
  }, [vmId, selectedProject, selectedFile, searchQuery]);

  const handleSearchKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLInputElement>) => {
      if (e.key === 'Enter') {
        handleSearch();
      }
    },
    [handleSearch]
  );

  return (
    <div className="flex flex-col h-full bg-[var(--ui-surface)] border border-[var(--ui-border)] rounded-xl overflow-hidden">
      {/* Header */}
      <div className="flex items-center justify-between px-4 py-3 bg-[var(--ui-surface-muted)] border-b border-[var(--ui-border)]">
        <div className="flex items-center gap-2">
          <AppIcon name="file" size={18} className="text-[var(--ui-info-fg)]" />
          <h3 className="text-sm font-semibold text-[var(--ui-text)]">
            Logs — {vmLabel}
          </h3>
        </div>
        <IconButton
          icon="x"
          size="sm"
          onClick={onClose}
          ariaLabel="Close log viewer"
        />
      </div>

      {/* Controls */}
      <div className="flex flex-col sm:flex-row flex-wrap items-stretch sm:items-center gap-3 px-4 py-3 bg-[var(--ui-surface)] border-b border-[var(--ui-border)]">
        <div className="flex items-center gap-2">
          <label htmlFor="log-project-select" className="text-xs text-[var(--ui-text-muted)] whitespace-nowrap">
            Project:
          </label>
          <Select
            id="log-project-select"
            value={selectedProject}
            onChange={(e) => setSelectedProject(e.target.value)}
            disabled={isLoadingProjects}
            className="flex-1 sm:flex-none min-w-0 !h-8 text-xs"
          >
            <option value="">Select project...</option>
            {projects.map((project) => (
              <option key={project.name} value={project.name}>
                {project.name} ({project.logCount} logs)
              </option>
            ))}
          </Select>
        </div>

        <div className="flex items-center gap-2">
          <label htmlFor="log-file-select" className="text-xs text-[var(--ui-text-muted)] whitespace-nowrap">
            File:
          </label>
          <Select
            id="log-file-select"
            value={selectedFile}
            onChange={(e) => setSelectedFile(e.target.value)}
            disabled={!selectedProject || isLoadingFiles}
            className="flex-1 sm:flex-none min-w-0 !h-8 text-xs"
          >
            <option value="">Select file...</option>
            {logFiles.map((file) => (
              <option key={file.filename} value={file.filename}>
                {file.filename} ({file.date})
              </option>
            ))}
          </Select>
        </div>

        <div className="flex items-center gap-2 flex-1 min-w-0">
          <div className="relative flex-1 min-w-0">
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              onKeyDown={handleSearchKeyDown}
              placeholder="Search logs..."
              disabled={!selectedProject}
              className="ui-field ui-field-sm w-full pl-8 pr-3"
            />
            <AppIcon
              name="search"
              size={14}
              className="absolute left-2.5 top-1/2 -translate-y-1/2 text-[var(--ui-text-muted)] pointer-events-none"
            />
          </div>
          <Button
            variant="primary"
            size="sm"
            onClick={handleSearch}
            disabled={!selectedProject || !searchQuery.trim()}
            className="shrink-0"
          >
            Search
          </Button>
        </div>
      </div>

      {error && (
        <div className="px-4 py-2 bg-[var(--ui-danger-bg)] border-b border-[var(--ui-danger-border)]">
          <p className="text-sm text-[var(--ui-danger-fg)]">{error}</p>
        </div>
      )}

      {/* Log entries (dark terminal surface for ANSI/severity contrast) */}
      <div
        ref={logContainerRef}
        onScroll={handleScroll}
        className="flex-1 overflow-y-auto p-4 font-mono text-xs leading-relaxed bg-[#0c0c0d] text-[#d4d4d8]"
      >
        {isLoadingProjects && (
          <div className="flex items-center justify-center py-8">
            <p className="text-[#a1a1aa] text-sm">Loading projects...</p>
          </div>
        )}

        {isLoadingLogs && (
          <div className="flex items-center justify-center py-8">
            <p className="text-[#a1a1aa] text-sm">Loading log entries...</p>
          </div>
        )}

        {!isLoadingProjects && !isLoadingLogs && !selectedProject && (
          <div className="flex items-center justify-center py-8">
            <p className="text-[#71717a] text-sm">Select a project to view logs</p>
          </div>
        )}

        {!isLoadingLogs && selectedProject && !selectedFile && logFiles.length > 0 && (
          <div className="flex items-center justify-center py-8">
            <p className="text-[#71717a] text-sm">Select a log file to view entries</p>
          </div>
        )}

        {!isLoadingLogs && selectedFile && logEntries.length === 0 && (
          <div className="flex items-center justify-center py-8">
            <p className="text-[#71717a] text-sm">No log entries found</p>
          </div>
        )}

        {logEntries.length > 0 && (
          <div className="space-y-0.5">
            {logEntries.map((entry, index) => (
              <div
                key={index}
                className={`flex items-start gap-2 py-0.5 px-2 rounded hover:bg-white/5 ${getLevelColor(entry.level)}`}
              >
                <span
                  className={`inline-block px-1.5 py-0 text-[10px] font-bold uppercase border rounded shrink-0 mt-0.5 ${getLevelBadgeClass(entry.level)}`}
                >
                  {entry.level}
                </span>
                {entry.timestamp && (
                  <span className="text-[#71717a] shrink-0 whitespace-nowrap">
                    {entry.timestamp}
                  </span>
                )}
                <span className="break-all">{entry.message}</span>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
