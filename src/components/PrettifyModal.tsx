'use client';

import { useMemo, useState } from 'react';
import { AppIcon, Button, PanelTabs } from '@/components/ui';
import { expandNestedJsonStrings, stripAnsiCodes } from '@/lib/toolbox/utils';

const expandJsonStrings = expandNestedJsonStrings;

interface PrettifyModalProps {
  isOpen: boolean;
  onClose: () => void;
  rawText: string;
}

export default function PrettifyModal({ isOpen, onClose, rawText }: PrettifyModalProps) {
  const [viewMode, setViewMode] = useState<'pretty' | 'raw'>('pretty');

  // Strip ANSI codes and try to parse/format JSON
  const formatted = useMemo(() => {
    const clean = stripAnsiCodes(rawText).trim();

    // Try to find and format JSON objects in the text
    const results: ({ type: 'json'; content: unknown } | { type: 'text'; content: string })[] = [];
    const lines = clean.split('\n');

    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed) continue;

      // Try to parse as JSON
      if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
        try {
          const parsed = JSON.parse(trimmed);
          // Recursively expand JSON strings inside values
          const expanded = expandJsonStrings(parsed);
          results.push({ type: 'json', content: expanded });
          continue;
        } catch {
          // Not valid JSON
        }
      }

      // Try to find JSON embedded in the line
      const jsonStart = trimmed.indexOf('{');
      if (jsonStart > 0) {
        const candidate = trimmed.slice(jsonStart);
        try {
          const parsed = JSON.parse(candidate);
          const expanded = expandJsonStrings(parsed);
          const prefix = trimmed.slice(0, jsonStart);
          results.push({ type: 'text', content: prefix });
          results.push({ type: 'json', content: expanded });
          continue;
        } catch {
          // Not valid JSON
        }
      }

      results.push({ type: 'text', content: trimmed });
    }

    return results;
  }, [rawText]);

  const copyToClipboard = () => {
    const text = formatted.map((r) => 
      r.type === 'json' ? JSON.stringify(r.content, null, 2) : r.content
    ).join('\n');
    navigator.clipboard.writeText(text);
  };

  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
      <div className="fixed inset-0 bg-black/50 backdrop-blur-[2px]" onClick={onClose} aria-hidden="true" />
      <div role="dialog" aria-modal="true" className="relative w-full max-w-3xl max-h-[85vh] ui-dialog rounded-2xl flex flex-col">
        {/* Header */}
        <div className="flex items-center justify-between px-5 py-3 border-b border-[var(--ui-border)]">
          <h2 className="text-lg font-semibold">
            Prettify Log
          </h2>
          <div className="flex items-center gap-2">
            {/* View toggle */}
            <PanelTabs
              ariaLabel="Prettify view mode"
              size="sm"
              value={viewMode}
              onChange={setViewMode}
              tabs={[
                { id: 'pretty', label: 'Pretty' },
                { id: 'raw', label: 'Raw' },
              ]}
            />
            {/* Copy */}
            <Button
              type="button"
              size="sm"
              leadingIcon={<AppIcon name="copy" size={13} />}
              onClick={copyToClipboard}
            >
              Copy
            </Button>
            {/* Close */}
            <button type="button" onClick={onClose} className="icon-action text-[var(--ui-text-muted)]" aria-label="Close">
              <AppIcon name="x" size={18} />
            </button>
          </div>
        </div>

        {/* Content */}
        <div className="flex-1 overflow-auto p-4">
          {viewMode === 'raw' ? (
            <pre className="text-xs font-mono whitespace-pre-wrap break-all">
              {rawText}
            </pre>
          ) : (
            <div className="space-y-2">
              {formatted.map((block, i) => (
                <div key={i}>
                  {block.type === 'json' ? (
                    <pre className="text-xs font-mono bg-[var(--ui-surface-muted)] rounded-xl p-3 border border-[var(--ui-border)] overflow-x-auto whitespace-pre-wrap">
                      <JsonHighlight json={JSON.stringify(block.content, null, 2)} />
                    </pre>
                  ) : (
                    <p className="text-xs text-[var(--ui-text-muted)] font-mono">{String(block.content)}</p>
                  )}
                </div>
              ))}
              {formatted.length === 0 && (
                <p className="text-sm text-[var(--ui-text-muted)]">No content to display</p>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

/**
 * Renders JSON with syntax highlighting using pure React elements (no raw HTML injection).
 */
function JsonHighlight({ json }: { json: string }) {
  const tokenPattern =
    /("(?:\\.|[^"\\])*")(\s*:)?|\b(true|false|null)\b|(-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)/g;
  const parts: React.ReactNode[] = [];
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  let key = 0;

  while ((match = tokenPattern.exec(json)) !== null) {
    if (match.index > lastIndex) {
      parts.push(json.slice(lastIndex, match.index));
    }
    const [full, strLit, colon, boolOrNull, numLit] = match;
    if (strLit !== undefined) {
      if (colon !== undefined) {
        parts.push(
          <span key={key++} className="text-cyan-400">
            {strLit}
          </span>
        );
        parts.push(colon);
      } else {
        parts.push(
          <span key={key++} className="text-green-400">
            {strLit}
          </span>
        );
      }
    } else if (boolOrNull !== undefined) {
      const cls =
        boolOrNull === 'null' ? 'text-[var(--ui-text-muted)]' : 'text-purple-400';
      parts.push(
        <span key={key++} className={cls}>
          {boolOrNull}
        </span>
      );
    } else if (numLit !== undefined) {
      parts.push(
        <span key={key++} className="text-yellow-400">
          {numLit}
        </span>
      );
    } else {
      parts.push(full);
    }
    lastIndex = tokenPattern.lastIndex;
  }
  if (lastIndex < json.length) {
    parts.push(json.slice(lastIndex));
  }

  return <code>{parts}</code>;
}
