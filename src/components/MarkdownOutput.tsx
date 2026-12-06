'use client';
import { useState, type ReactNode, type ReactElement, isValidElement } from 'react';
import { openExternalUrl } from '@/lib/ops-preview';
import { formatMessageTimestamp } from '@/lib/ai/conversations';
import { AppIcon, useSnackbar } from './ui';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';

function codeText(node: ReactNode): string {
  return typeof node === 'string'
    ? node
    : Array.isArray(node)
      ? node.map(codeText).join('')
      : isValidElement(node)
        ? codeText((node as ReactElement<{ children?: ReactNode }>).props.children)
        : '';
}

function CodeBlock({ children }: { children?: ReactNode }) {
  const [status, setStatus] = useState('');
  const { notify } = useSnackbar();
  return (
    <div className="relative">
      <span className="ui-tip-wrap absolute right-2 top-2" data-tooltip={status || 'Copy code'}>
        <button
          type="button"
          aria-label="Copy code"
          className="chat-msg-icon-btn bg-[var(--ui-surface-elevated)] border border-[var(--ui-border)]"
          onClick={async () => {
            try {
              await navigator.clipboard.writeText(codeText(children));
              setStatus('Copied');
              notify({ message: 'Code copied', tone: 'success' });
            } catch {
              setStatus('Clipboard unavailable');
            }
          }}
        >
          <AppIcon name="copy" size={13} />
        </button>
      </span>
      <pre className="pr-14">{children}</pre>
      <span role="status" className="sr-only">{status}</span>
    </div>
  );
}

function CopyOutput({ content }: { content: string }) {
  const [status, setStatus] = useState('');
  const { notify } = useSnackbar();
  return (
    <>
      <span className="ui-tip-wrap" data-tooltip={status || 'Copy'}>
        <button
          type="button"
          aria-label="Copy response"
          className="chat-msg-icon-btn"
          onClick={async () => {
            try {
              await navigator.clipboard.writeText(content);
              setStatus('Copied');
              notify({ message: 'Response copied', tone: 'success' });
            } catch {
              setStatus('Clipboard unavailable');
            }
          }}
        >
          <AppIcon name="copy" size={13} />
        </button>
      </span>
      <span role="status" className="sr-only">{status}</span>
    </>
  );
}

export default function MarkdownOutput({
  content,
  filename = 'analysis.md',
  downloadable = true,
  timestamp,
  pending = false,
}: {
  content: string;
  filename?: string;
  downloadable?: boolean;
  timestamp?: string;
  pending?: boolean;
}) {
  function download() {
    const url = URL.createObjectURL(new Blob([content], { type: 'text/markdown;charset=utf-8' }));
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = filename;
    anchor.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  const formattedTime = formatMessageTimestamp(timestamp);
  return (
    <div className="min-w-0">
      <div className="markdown-output">
        <ReactMarkdown
          remarkPlugins={[remarkGfm]}
          skipHtml
          components={{
            pre: ({ children }) => <CodeBlock>{children}</CodeBlock>,
            a: ({ children, href }) => {
              // Every activation (click, middle click, modifier click) goes through the guard; non-http(s) schemes get no href and never open.
              const safe = href && /^https?:\/\//i.test(href) ? href : undefined;
              const open = (e: { preventDefault(): void }) => {
                e.preventDefault();
                if (safe) void openExternalUrl(safe);
              };
              return <a href={safe} rel="noopener noreferrer" onClick={open} onAuxClick={open}>{children}</a>;
            },
            img: ({ alt }) => <span className="text-xs opacity-70">{alt || 'Image'}</span>,
          }}
        >
          {content}
        </ReactMarkdown>
      </div>
      {downloadable && !pending && (
        <div className="response-actions mt-2.5 flex items-center gap-1.5 text-[var(--ui-text-muted)]">
          <CopyOutput content={content} />
          <span className="ui-tip-wrap" data-tooltip="Download Markdown">
            <button type="button" onClick={download} className="chat-msg-icon-btn" aria-label="Download Markdown">
              <AppIcon name="download" size={13} />
            </button>
          </span>
          {formattedTime && (
            <span className="chat-assistant-meta inline-flex items-center gap-1 ml-1" title={new Date(timestamp!).toLocaleString()}>
              <AppIcon name="clock" size={12} />
              {formattedTime}
            </span>
          )}
        </div>
      )}
    </div>
  );
}
