'use client';

import { useMemo, useState } from 'react';
import Dialog from '@/components/Dialog';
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
    <Dialog title="Prettify Log" onClose={onClose} className="max-w-3xl">
      <div className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-[var(--ui-border)]">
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
          <Button
            type="button"
            size="sm"
            leadingIcon={<AppIcon name="copy" size={13} />}
            onClick={copyToClipboard}
          >
            Copy
          </Button>
        </div>

        <div className="max-h-[65vh] overflow-y-auto pr-1">
          {viewMode === 'raw' ? (
            <pre className="text-xs font-mono whitespace-pre-wrap break-all">
              {rawText}
            </pre>
          ) : (
            <div className="space-y-2">
              {formatted.map((block, i) => (
                <div key={i}>
                  {block.type === 'json' ? (
                    <pre className="text-xs font-mono bg-[var(--ui-surface-subtle)] rounded-xl p-3 border border-[var(--ui-border)] overflow-x-auto whitespace-pre-wrap">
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
    </Dialog>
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
          <span key={key++} className="text-cyan-800 dark:text-cyan-300">
            {strLit}
          </span>
        );
        parts.push(colon);
      } else {
        parts.push(
          <span key={key++} className="text-green-800 dark:text-green-300">
            {strLit}
          </span>
        );
      }
    } else if (boolOrNull !== undefined) {
      const cls =
        boolOrNull === 'null' ? 'text-[var(--ui-text-muted)]' : 'text-purple-700 dark:text-purple-300';
      parts.push(
        <span key={key++} className={cls}>
          {boolOrNull}
        </span>
      );
    } else if (numLit !== undefined) {
      parts.push(
        <span key={key++} className="text-amber-800 dark:text-amber-300">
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
