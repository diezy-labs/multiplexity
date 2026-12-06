'use client';
import { defaultAppearance, terminalAppearance, validAppearance, type Appearance } from '@/lib/appearance';

import { useEffect, useRef, useCallback, useState } from 'react';
import { AppIcon, Button } from '@/components/ui';
import { Terminal as XTerm } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import { io, Socket } from 'socket.io-client';
import TerminalSearchBar from './TerminalSearchBar';
import AIAnalyzeModal from './AIAnalyzeModal';
import PrettifyModal from './PrettifyModal';
import '@xterm/xterm/css/xterm.css';

interface TerminalProps {
  vmId: string;
  vmLabel: string;
  isActive: boolean;
  onClose: () => void;
  onError?: (message: string) => void;
  onGitBranchChange?: (branch: string | null) => void;
  pendingCommand?: { command: string; timestamp: number };
  manualSession?: boolean;
}

type ConnectionState = 'connecting' | 'connected' | 'disconnected' | 'error';

export default function Terminal({ vmId, vmLabel, isActive, onClose, onError, onGitBranchChange, pendingCommand, manualSession = false }: TerminalProps) {
  const terminalRef = useRef<HTMLDivElement>(null);
  const xtermRef = useRef<XTerm | null>(null);
  const fitAddonRef = useRef<FitAddon | null>(null);
  const socketRef = useRef<Socket | null>(null);
  const resizeObserverRef = useRef<ResizeObserver | null>(null);
  const [connectionState, setConnectionState] = useState<ConnectionState>('connecting');
  const [errorMessage, setErrorMessage] = useState<string>('');
  const [dirEntries, setDirEntries] = useState<{ name: string; isDir: boolean; path: string }[]>([]);
  const [currentDir, setCurrentDir] = useState('');
  const [loadingLogs, setLoadingLogs] = useState(false);
  const [selectedText, setSelectedText] = useState('');
  const [showAIAnalyze, setShowAIAnalyze] = useState(false);
  const [showPrettify, setShowPrettify] = useState(false);
  const [gitBranch, setGitBranch] = useState<string | null>(null);
  const lastDirRef = useRef<string>(
    typeof window !== 'undefined'
      ? (localStorage.getItem(`terminal-lastdir-${vmId}`) || '')
      : ''
  );
  const gitCheckTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const inputBufferRef = useRef<string>('');
  const cwdDetectedRef = useRef<boolean>(false);
  const lastExecutedCmdTimestamp = useRef<number>(0);
  const pendingCommandRef = useRef(pendingCommand);
  const readyRef = useRef(false);
  pendingCommandRef.current = pendingCommand;

  // Execute pending command if terminal is already connected
  useEffect(() => {
    if (
      !manualSession && pendingCommand &&
      pendingCommand.timestamp > lastExecutedCmdTimestamp.current
    ) {
      lastExecutedCmdTimestamp.current = pendingCommand.timestamp;
      if (connectionState === 'connected' && socketRef.current?.connected) {
        setTimeout(() => {
          socketRef.current?.emit('terminal:input', `${pendingCommand.command}\n`);
          xtermRef.current?.focus();
        }, 150);
      }
    }
  }, [pendingCommand, connectionState, manualSession]);

  const sendCommand = useCallback((command: string) => {
    if (socketRef.current?.connected) {
      socketRef.current.emit('terminal:input', command + '\n');
    }
  }, []);

  const listDirectory = useCallback((dir?: string) => {
    if (socketRef.current?.connected) {
      setLoadingLogs(true);
      socketRef.current.emit('terminal:list-logs', vmId, dir || undefined);
    }
  }, [vmId]);

  const toggleSearchBar = useCallback(() => {
    if (connectionState === 'connected') {
      const cwd = currentDir || lastDirRef.current || undefined;
      if (dirEntries.length === 0 || (cwd && cwd !== currentDir)) {
        setTimeout(() => listDirectory(cwd), 100);
      }
    }
    setTimeout(() => {
      if (fitAddonRef.current && xtermRef.current) {
        try {
          fitAddonRef.current.fit();
        } catch {
          // Ignore
        }
      }
    }, 50);
  }, [listDirectory, dirEntries.length, currentDir, connectionState]);
  const connect = useCallback(() => {
    setConnectionState('connecting');
    setErrorMessage('');

    // Initialize xterm.js
    if (!xtermRef.current && terminalRef.current) {
      const term = new XTerm({
        cursorBlink: true,
        ...(() => {
          try { const value = JSON.parse(localStorage.getItem('manager-appearance') || 'null'); return terminalAppearance(validAppearance(value) ? value : defaultAppearance); }
          catch { return terminalAppearance(defaultAppearance); }
        })(),
        allowProposedApi: true,
      });

      const fitAddon = new FitAddon();
      term.loadAddon(fitAddon);
      term.open(terminalRef.current);
      fitAddon.fit();

      // Register input handler — only once when xterm is created
      term.onData((data: string) => {
        if (socketRef.current?.connected && (!manualSession || readyRef.current)) {
          socketRef.current.emit('terminal:input', data);
          if (manualSession) return;

          // Track typed input to detect cd commands
          if (data === '\r' || data === '\n') {
            // User pressed Enter — check if they typed a cd command
            const typed = inputBufferRef.current.trim();
            if (typed.startsWith('cd ')) {
              const dir = typed.slice(3).trim().replace(/["']/g, '');
              if (dir && dir !== '-') {
                // Don't save from input buffer — prompt detection handles it correctly
                // (input buffer is unreliable due to Tab autocomplete)
                console.log(`[Terminal:${vmId}] cd command entered:`, dir, '— prompt detection will save full path');
                // Re-check git branch after cd
                if (gitCheckTimerRef.current) {
                  clearTimeout(gitCheckTimerRef.current);
                }
                gitCheckTimerRef.current = setTimeout(() => {
                  socketRef.current?.emit('terminal:check-git', vmId, dir);
                }, 1000);
              }
            }
            inputBufferRef.current = '';
          } else if (data === '\x7f' || data === '\b') {
            // Backspace — remove last char from buffer
            inputBufferRef.current = inputBufferRef.current.slice(0, -1);
          } else if (data.length === 1 && data >= ' ') {
            // Regular printable character
            inputBufferRef.current += data;
          } else if (data.length > 1 && !data.startsWith('\x1b')) {
            // Pasted text
            inputBufferRef.current += data;
          }
        }
      });

      // Detect text selection
      term.onSelectionChange(() => {
        const selection = term.getSelection() || '';
        setSelectedText(selection);
      });

      xtermRef.current = term;
      fitAddonRef.current = fitAddon;
    }

    // Connect Socket.IO
    const socket = io({
      path: '/api/socketio',
      transports: ['websocket', 'polling'],
      ...(manualSession ? { forceNew: true, reconnection: false } : {}),
    });

    socketRef.current = socket;

    socket.on('connect', () => {
      if (!manualSession) setConnectionState('connected');
      console.log(`[Terminal:${vmId}] Socket connected`);

      // Get current terminal size and send with open request
      let initialSize = { cols: 80, rows: 24 };
      if (fitAddonRef.current && xtermRef.current) {
        try {
          fitAddonRef.current.fit();
          initialSize = { cols: xtermRef.current.cols, rows: xtermRef.current.rows };
        } catch {
          // use defaults
        }
      }

      socket.emit('terminal:open', vmId, initialSize);
      if (manualSession) return;

      // After shell is ready, cd to pending command or last known directory
      const pendingCmd = pendingCommandRef.current?.command;
      const savedDir = lastDirRef.current;
      const cmdToRun = pendingCmd || (savedDir ? `cd ${savedDir} && clear` : null);

      if (cmdToRun) {
        // Wait for the first prompt to appear (indicates shell is ready)
        // then send the command so the shell executes it cleanly
        let prompted = false;
        const promptHandler = (data: string) => {
          // Detect prompt: typically ends with $ or # after user@host:path
          if (!prompted && (data.includes('$') || data.includes('#'))) {
            prompted = true;
            socket.off('terminal:output', promptHandler);
            if (pendingCommandRef.current) {
              lastExecutedCmdTimestamp.current = pendingCommandRef.current.timestamp;
            }
            console.log(`[Terminal:${vmId}] Prompt detected, sending: ${cmdToRun}`);
            // Small delay to ensure prompt is fully rendered
            setTimeout(() => {
              socket.emit('terminal:input', `${cmdToRun}\n`);
              xtermRef.current?.focus();
            }, 200);
          }
        };
        socket.on('terminal:output', promptHandler);
        // Fallback: if no prompt detected within 5s, try anyway
        setTimeout(() => {
          if (!prompted) {
            socket.off('terminal:output', promptHandler);
            if (pendingCommandRef.current) {
              lastExecutedCmdTimestamp.current = pendingCommandRef.current.timestamp;
            }
            console.log(`[Terminal:${vmId}] No prompt detected after 5s, forcing: ${cmdToRun}`);
            socket.emit('terminal:input', `${cmdToRun}\n`);
            xtermRef.current?.focus();
          }
        }, 5000);
      }

      // Send resize again after shell is fully ready
      const sendResize = () => {
        if (fitAddonRef.current && xtermRef.current) {
          try {
            fitAddonRef.current.fit();
            const { cols, rows } = xtermRef.current;
            socket.emit('terminal:resize', cols, rows);
          } catch {
            // ignore
          }
        }
      };
      setTimeout(sendResize, 1000);

      // Check git branch after shell is ready
      setTimeout(() => {
        socket.emit('terminal:check-git', vmId);
      }, 2000);

      // Auto-load directory listing for file browser after shell is ready
      setTimeout(() => {
        // Use prompt-detected path (lastDirRef gets updated by prompt detection)
        const cwd = lastDirRef.current || undefined;
        console.log(`[Terminal:${vmId}] Loading file browser at:`, cwd || '(home)');
        socket.emit('terminal:list-logs', vmId, cwd);
        setLoadingLogs(true);
      }, savedDir ? 3500 : 2000);
    });

    socket.on('terminal:ready', () => {
      readyRef.current = true;
      if (manualSession) setConnectionState('connected');
    });

    socket.on('terminal:output', (data: string) => {
      if (xtermRef.current) {
        xtermRef.current.write(data);
      }
      if (manualSession) return;

      // Parse prompt to detect current working directory
      // Strip ANSI escape codes first for reliable matching
      // eslint-disable-next-line no-control-regex -- Strip terminal escape sequences.
      const cleanData = data.replace(/\x1b\[[0-9;]*[a-zA-Z]/g, '').replace(/\x1b\][^\x07]*\x07/g, '');

      // Log raw data for debugging (only short chunks that might contain prompts)
      if (cleanData.includes('$') || cleanData.includes('#')) {
        console.log(`[Terminal:${vmId}] clean prompt:`, JSON.stringify(cleanData.slice(-100)));
      }

      // Common prompt formats:
      // user@host:path$ or user@host:path#
      // administrator@172:~/AppGolang/beedle-epay$
      const promptPatterns = [
        /[@\w.-]+:([~/][^$#\n\r]*?)[$#]\s*$/m,
        /\[?[\w.-]+@[\w.-]+[\s:]+([~/][^\]$#\n\r]*?)\]?[$#]\s*$/m,
        /:([~/][^$#\n\r]*?)[$#]\s*$/m,
      ];
      for (const pattern of promptPatterns) {
        const promptMatch = cleanData.match(pattern);
        if (promptMatch) {
          const detectedPath = promptMatch[1].trim();
          if (detectedPath && detectedPath !== lastDirRef.current) {
            lastDirRef.current = detectedPath;
            try { localStorage.setItem(`terminal-lastdir-${vmId}`, detectedPath); } catch { /* Storage can be unavailable in restricted browser profiles. */ }
            cwdDetectedRef.current = true;
            console.log(`[Terminal:${vmId}] Prompt path detected, saved:`, detectedPath);
            // Auto-refresh file browser to match current directory
            if (socketRef.current?.connected) {
              socketRef.current.emit('terminal:list-logs', vmId, detectedPath);
            }
          }
          break;
        }
      }
    });

    socket.on('terminal:error', (message: string) => {
      readyRef.current = false;
      setConnectionState('error');
      setErrorMessage(message);
      if (onError) {
        onError(message);
      }
    });

    socket.on('terminal:close', () => {
      readyRef.current = false;
      setConnectionState(previous => previous === 'error' ? previous : 'disconnected');
    });

    socket.on('connect_error', (err) => {
      setConnectionState('error');
      setErrorMessage(err.message || 'Failed to connect to server');
    });

    socket.on('disconnect', (reason) => {
      readyRef.current = false;
      if (reason !== 'io client disconnect') {
        setConnectionState('disconnected');
      }
    });

    // Listen for log file list response
    socket.on('terminal:log-files', (data: { directory: string; entries: { name: string; isDir: boolean; path: string }[] }) => {
      setDirEntries(data.entries);
      setCurrentDir(data.directory);
      setLoadingLogs(false);
      // Don't overwrite lastDirRef here — prompt detection is the source of truth for cd path
    });

    // Listen for git info response
    socket.on('terminal:git-info', (data: { isGit: boolean; branch: string | null; directory: string }) => {
      if (data.isGit && data.branch) {
        setGitBranch(data.branch);
        onGitBranchChange?.(data.branch);
      } else {
        setGitBranch(null);
        onGitBranchChange?.(null);
      }
    });

    // Forward xterm input to server — only register once during xterm initialization
    // (moved to after xterm creation above to avoid duplicate listeners on reconnect)
  }, [vmId, onError, onGitBranchChange, manualSession]);

  const disconnect = useCallback(() => {
    readyRef.current = false;
    if (socketRef.current) {
      socketRef.current.emit('terminal:close');
      socketRef.current.disconnect();
      socketRef.current = null;
    }
  }, []);

  const retry = useCallback(() => {
    disconnect();
    // Clear the terminal
    if (xtermRef.current) {
      xtermRef.current.clear();
    }
    connect();
  }, [disconnect, connect]);

  // Initialize terminal and connect on mount
  useEffect(() => {
    connect();

    return () => {
      // Cleanup on unmount
      disconnect();

      if (gitCheckTimerRef.current) {
        clearTimeout(gitCheckTimerRef.current);
      }

      if (resizeObserverRef.current) {
        resizeObserverRef.current.disconnect();
        resizeObserverRef.current = null;
      }

      if (xtermRef.current) {
        xtermRef.current.dispose();
        xtermRef.current = null;
      }

      fitAddonRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const update = (event: Event) => {
      const value = (event as CustomEvent<Appearance>).detail;
      if (!validAppearance(value) || !xtermRef.current) return;
      Object.assign(xtermRef.current.options, terminalAppearance(value));
      try { fitAddonRef.current?.fit(); } catch { /* Wait for the terminal container to become visible. */ }
    };
    window.addEventListener('terminal-appearance',update);
    return () => window.removeEventListener('terminal-appearance',update);
  }, []);

  // Handle resize with ResizeObserver
  useEffect(() => {
    if (!terminalRef.current || !fitAddonRef.current) return;

    const observer = new ResizeObserver(() => {
      if (fitAddonRef.current && xtermRef.current && isActive) {
        try {
          fitAddonRef.current.fit();
          const { cols, rows } = xtermRef.current;
          if (socketRef.current?.connected) {
            socketRef.current.emit('terminal:resize', cols, rows);
          }
        } catch {
          // Ignore resize errors during transitions
        }
      }
    });

    observer.observe(terminalRef.current);
    resizeObserverRef.current = observer;

    return () => {
      observer.disconnect();
    };
  }, [isActive]);

  // Re-fit when tab becomes active
  useEffect(() => {
    if (isActive && fitAddonRef.current && xtermRef.current) {
      setTimeout(() => {
        try {
          fitAddonRef.current?.fit();
          if (xtermRef.current && socketRef.current?.connected) {
            const { cols, rows } = xtermRef.current;
            socketRef.current.emit('terminal:resize', cols, rows);
          }
        } catch {
          // Ignore
        }
      }, 50);
    }
  }, [isActive]);

  // Keyboard shortcut: Ctrl+Shift+F to toggle search
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.ctrlKey && e.shiftKey && e.key === 'F' && isActive) {
        e.preventDefault();
        toggleSearchBar();
      }
    };
    if (manualSession) return;
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isActive, toggleSearchBar, manualSession]);

  return (
    <div className={`flex flex-col h-full ${isActive ? '' : 'hidden'}`}>
      {/* Search toolbar — always visible */}
      {!manualSession && <TerminalSearchBar
        onExecute={sendCommand}
        visible={true}
        onToggle={toggleSearchBar}
        dirEntries={dirEntries}
        currentDir={currentDir}
        loadingLogs={loadingLogs}
        onNavigate={listDirectory}
      />}

      {/* Terminal toolbar — only show when there's content */}
      {!manualSession && (selectedText || gitBranch) && (
        <div className="flex items-center justify-end px-2 py-1 bg-[#141416] border-b border-[#27272a] gap-1.5">
          {/* Buttons that show when text is selected */}
          {selectedText && (
            <div className="flex items-center gap-1.5 mr-auto">
              <Button
                size="sm"
                variant="ghost"
                leadingIcon={<AppIcon name="lightbulb" size={13} />}
                onClick={() => setShowPrettify(true)}
                title="Format & prettify selected text"
              >
                Prettify
              </Button>
              <Button
                size="sm"
                variant="primary"
                leadingIcon={<AppIcon name="chats" size={13} />}
                onClick={() => setShowAIAnalyze(true)}
                title="Analyze selected text with AI"
              >
                AI Analyze
              </Button>
              <Button
                size="sm"
                variant="ghost"
                leadingIcon={<AppIcon name="copy" size={13} />}
                aria-label="Copy terminal selection"
                title="Copy selected text"
                onMouseDown={event => event.preventDefault()}
                onClick={() => void navigator.clipboard.writeText(selectedText).catch(() => setErrorMessage('Clipboard unavailable.'))}
              >
                Copy
              </Button>
            </div>
          )}
          {gitBranch && (
            <span className={`flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium text-amber-400 ${!selectedText ? 'mr-auto' : ''}`} title={`Git: ${gitBranch}`}>
              <AppIcon name="branch" size={13} />
              {gitBranch}
            </span>
          )}
        </div>
      )}

      {/* Terminal container */}
      <div
        ref={terminalRef}
        className="flex-1 bg-black"
        style={{ minHeight: '300px' }}
      />

      {/* Connection state overlays */}
      {connectionState === 'connecting' && (
        <div className="absolute inset-0 flex items-center justify-center bg-black/80 z-10">
          <div className="text-center">
            <AppIcon name="reload" size={28} className="animate-spin text-[var(--ui-accent)] mx-auto mb-3" />
            <p className="text-[#d4d4d8] text-sm">Connecting to {vmLabel}...</p>
          </div>
        </div>
      )}

      {connectionState === 'error' && (
        <div className="absolute inset-0 flex items-center justify-center bg-black/80 z-10">
          <div className="text-center max-w-sm px-4">
            <AppIcon name="warning" size={40} className="text-[var(--ui-danger-fg)] mx-auto mb-3" />
            <p className="text-[var(--ui-danger-fg)] font-medium mb-2">Connection Error</p>
            <p className="text-[#a1a1aa] text-sm mb-4">{errorMessage}</p>
            <div className="flex gap-3 justify-center">
              <Button variant="primary" size="sm" onClick={retry}>
                Retry
              </Button>
              <Button size="sm" onClick={onClose}>
                Close
              </Button>
            </div>
          </div>
        </div>
      )}

      {connectionState === 'disconnected' && (
        <div className="absolute inset-0 flex items-center justify-center bg-black/80 z-10">
          <div className="text-center max-w-sm px-4">
            <AppIcon name="lightning" size={40} className="text-amber-400 mx-auto mb-3" />
            <p className="text-amber-400 font-medium mb-2">Disconnected</p>
            <p className="text-[#a1a1aa] text-sm mb-4">The terminal session has ended.</p>
            <div className="flex gap-3 justify-center">
              <Button variant="primary" size="sm" onClick={retry}>
                Reconnect
              </Button>
              <Button size="sm" onClick={onClose}>
                Close
              </Button>
            </div>
          </div>
        </div>
      )}

      {/* AI Analyze Modal */}
      <AIAnalyzeModal
        isOpen={showAIAnalyze}
        onClose={() => setShowAIAnalyze(false)}
        logText={selectedText}
      />

      {/* Prettify Modal */}
      <PrettifyModal
        isOpen={showPrettify}
        onClose={() => setShowPrettify(false)}
        rawText={selectedText}
      />
    </div>
  );
}
