'use client';
import { useMemo, useState } from 'react';
import ChangePreview from '@/components/ChangePreview';
import Select from '@/components/Select';
import { AppIcon, Badge, Button, Card, PanelTabs } from '@/components/ui';
import {
  convertEpochOffline,
  decodeJwtOffline,
  filterLinesWithRegex,
  formatJsonText,
  transformEncodingOffline,
  type EncodeMode,
} from '@/lib/toolbox/utils';

export default function ToolboxPanel() {
  const [tool, setTool] = useState<'json' | 'jwt' | 'regex' | 'diff' | 'epoch' | 'encode'>('json');
  const [jsonIn, setJsonIn] = useState('');
  const [jwtIn, setJwtIn] = useState('');
  const [regexPat, setRegexPat] = useState('');
  const [regexText, setRegexText] = useState('');
  const [diffBefore, setDiffBefore] = useState('');
  const [diffAfter, setDiffAfter] = useState('');
  const [epochIn, setEpochIn] = useState('');
  const [encodeIn, setEncodeIn] = useState('');
  const [encodeMode, setEncodeMode] = useState<EncodeMode>('base64-encode');
  const [copied, setCopied] = useState(false);

  const jsonResult = useMemo(() => formatJsonText(jsonIn), [jsonIn]);
  const jwtResult = useMemo(() => (jwtIn.trim() ? decodeJwtOffline(jwtIn) : {}), [jwtIn]);
  const regexResult = useMemo(() => filterLinesWithRegex(regexText, regexPat), [regexText, regexPat]);
  const epochResult = useMemo(() => convertEpochOffline(epochIn), [epochIn]);
  const encodeResult = useMemo(() => transformEncodingOffline(encodeIn, encodeMode), [encodeIn, encodeMode]);

  function copyOutput(text: string) {
    if (!text) return;
    void navigator.clipboard.writeText(text).then(() => {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1200);
    });
  }

  return (
    <Card as="section" className="p-4 space-y-3 overflow-auto">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <PanelTabs
          ariaLabel="Offline Toolbox"
          size="sm"
          value={tool}
          onChange={setTool}
          tabs={[
            { id: 'json', label: 'JSON' },
            { id: 'jwt', label: 'JWT' },
            { id: 'regex', label: 'Regex' },
            { id: 'diff', label: 'Diff' },
            { id: 'epoch', label: 'Epoch' },
            { id: 'encode', label: 'Encode' },
          ]}
        />
        <Badge dot tone="success">Offline · Zero network</Badge>
      </div>

      {tool === 'json' && (
        <div className="grid gap-3 md:grid-cols-2 text-xs">
          <textarea
            className="ui-field ui-textarea h-72 font-mono"
            value={jsonIn}
            onChange={(e) => setJsonIn(e.target.value)}
            placeholder="Paste JSON or a nested JSON string…"
            aria-label="JSON input"
          />
          <div className="space-y-2 min-w-0">
            <div className="flex items-center justify-between">
              <span className={jsonResult.error ? 'text-[var(--ui-danger-fg)]' : 'opacity-70'}>
                {jsonResult.error || 'Formatted output'}
              </span>
              <Button
                size="sm"
                leadingIcon={<AppIcon name={copied ? 'check' : 'copy'} size={12} />}
                onClick={() => copyOutput(jsonResult.output)}
              >
                {copied ? 'Copied' : 'Copy'}
              </Button>
            </div>
            <pre className="h-64 overflow-auto rounded-xl border border-[var(--ui-border)] bg-[var(--ui-hover)] p-3 font-mono whitespace-pre-wrap">
              {jsonResult.output}
            </pre>
          </div>
        </div>
      )}

      {tool === 'jwt' && (
        <div className="space-y-3 text-xs">
          <textarea
            className="ui-field ui-textarea w-full h-24 font-mono"
            value={jwtIn}
            onChange={(e) => setJwtIn(e.target.value)}
            placeholder="Paste JWT (header.payload.signature)…"
            aria-label="JWT input"
          />
          {jwtResult.error && <p className="text-[var(--ui-danger-fg)]">{jwtResult.error}</p>}
          {(jwtResult.header || jwtResult.payload) && (
            <div className="grid gap-3 md:grid-cols-2">
              <pre className="rounded-xl border border-[var(--ui-border)] bg-[var(--ui-hover)] p-3 font-mono overflow-auto max-h-60">
                {JSON.stringify(jwtResult.header, null, 2)}
              </pre>
              <pre className="rounded-xl border border-[var(--ui-border)] bg-[var(--ui-hover)] p-3 font-mono overflow-auto max-h-60">
                {JSON.stringify(jwtResult.payload, null, 2)}
              </pre>
            </div>
          )}
        </div>
      )}

      {tool === 'regex' && (
        <div className="space-y-2.5 text-xs">
          <input
            className="ui-field w-full font-mono"
            value={regexPat}
            onChange={(e) => setRegexPat(e.target.value)}
            placeholder="Regex pattern (e.g. ERROR|timeout|Bearer\s+\S+)"
            aria-label="Regex pattern"
          />
          {regexResult.error && <p className="text-[var(--ui-danger-fg)]">{regexResult.error}</p>}
          <div className="grid gap-3 md:grid-cols-2">
            <textarea
              className="ui-field ui-textarea h-60 font-mono"
              value={regexText}
              onChange={(e) => setRegexText(e.target.value)}
              placeholder="Paste log lines…"
              aria-label="Logs for regex filtering"
            />
            <pre className="h-60 overflow-auto rounded-xl border border-[var(--ui-border)] bg-[var(--ui-hover)] p-3 font-mono whitespace-pre-wrap">
              {regexResult.matches.join('\n')}
            </pre>
          </div>
        </div>
      )}

      {tool === 'diff' && (
        <div className="space-y-3 text-xs">
          <div className="grid gap-3 md:grid-cols-2">
            <textarea
              className="ui-field ui-textarea h-36 font-mono"
              value={diffBefore}
              onChange={(e) => setDiffBefore(e.target.value)}
              placeholder="Original text…"
              aria-label="Original text"
            />
            <textarea
              className="ui-field ui-textarea h-36 font-mono"
              value={diffAfter}
              onChange={(e) => setDiffAfter(e.target.value)}
              placeholder="Modified text…"
              aria-label="Modified text"
            />
          </div>
          <ChangePreview before={diffBefore} after={diffAfter} />
        </div>
      )}

      {tool === 'epoch' && (
        <div className="space-y-3 text-xs">
          <div className="flex flex-wrap gap-2">
            <input
              className="ui-field flex-1 min-w-[220px] font-mono"
              value={epochIn}
              onChange={(e) => setEpochIn(e.target.value)}
              placeholder="Epoch seconds/ms (e.g. 1764374400) or ISO date…"
              aria-label="Epoch or ISO timestamp"
            />
            <Button size="sm" onClick={() => setEpochIn(String(Math.floor(Date.now() / 1000)))}>
              Now
            </Button>
          </div>
          {epochResult.error && <p className="text-[var(--ui-danger-fg)]">{epochResult.error}</p>}
          {epochResult.iso && (
            <div className="grid gap-2 sm:grid-cols-2 rounded-xl border border-[var(--ui-border)] bg-[var(--ui-hover)] p-3 font-mono">
              <div><span className="opacity-70">ISO 8601:</span> {epochResult.iso}</div>
              <div><span className="opacity-70">UTC:</span> {epochResult.utc}</div>
              <div><span className="opacity-70">Local:</span> {epochResult.local}</div>
              <div><span className="opacity-70">Seconds / ms:</span> {epochResult.seconds} / {epochResult.millis}</div>
            </div>
          )}
        </div>
      )}

      {tool === 'encode' && (
        <div className="space-y-3 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <Select value={encodeMode} onChange={(e) => setEncodeMode(e.target.value as EncodeMode)} aria-label="Encoding transform mode">
              <option value="base64-encode">Base64 Encode</option>
              <option value="base64-decode">Base64 Decode</option>
              <option value="url-encode">URL Encode</option>
              <option value="url-decode">URL Decode</option>
              <option value="html-escape">HTML Escape</option>
              <option value="html-unescape">HTML Unescape</option>
            </Select>
            <Button size="sm" leadingIcon={<AppIcon name={copied ? 'check' : 'copy'} size={12} />} onClick={() => copyOutput(encodeResult.output)}>
              {copied ? 'Copied' : 'Copy'}
            </Button>
          </div>
          {encodeResult.error && <p className="text-[var(--ui-danger-fg)]">{encodeResult.error}</p>}
          <div className="grid gap-3 md:grid-cols-2">
            <textarea
              className="ui-field ui-textarea h-44 font-mono"
              value={encodeIn}
              onChange={(e) => setEncodeIn(e.target.value)}
              placeholder="Paste text to encode/decode…"
              aria-label="Encode decode input"
            />
            <pre className="h-44 overflow-auto rounded-xl border border-[var(--ui-border)] bg-[var(--ui-hover)] p-3 font-mono whitespace-pre-wrap">
              {encodeResult.output}
            </pre>
          </div>
        </div>
      )}
    </Card>
  );
}
