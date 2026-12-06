export interface OpsPreviewRequest {
  opType: 'ocp_rollout' | 'ocp_configmap' | 'vm_service' | 'vm_config' | 'vm_git_pull' | 'kong_mutate';
  clusterId?: string;
  clusterLabel?: string;
  namespace?: string;
  target: string;
  kind?: string;
  method?: string;
  vmId?: string;
  summary?: string;
  diffPreview?: string;
  payload?: Record<string, unknown>;
}

export interface OpsPreviewResponse {
  preview: {
    opType: string;
    clusterId: string;
    clusterLabel: string;
    namespace: string;
    target: string;
    kind: string;
    environment: string;
    /** Classification from the API's canonical prod rule; the UI must not re-derive it. */
    isProd: boolean;
    policyAllowed: boolean;
    impact: string;
    diffPreview?: string;
    previewToken?: string;
  };
}

export async function requestOpsPreview(req: OpsPreviewRequest): Promise<OpsPreviewResponse['preview']> {
  const res = await fetch('/api/ops/preview', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(req),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || 'Policy preview failed.');
  return { ...data.preview, previewToken: data.previewToken };
}

/** Shows the API reason for a 4xx (403 policy denial carries `reason` and `receiptId`). */
export function opsDenialMessage(data: { error?: string; reason?: string; receiptId?: string }, fallback: string): string {
  const reason = data.error || data.reason || fallback;
  return data.receiptId ? `${reason} (receipt ${data.receiptId})` : reason;
}

export async function executeOpsAction<T = Record<string, unknown>>(req: OpsPreviewRequest, previewToken?: string): Promise<{
  receipt?: { id?: string; status?: string; summary?: string };
  result?: T;
  success?: boolean;
}> {
  const res = await fetch('/api/ops/execute', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...req, previewToken }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(opsDenialMessage(data, 'Operation execution failed.'));
  return data;
}

export async function openExternalUrl(url: string): Promise<void> {
  const trimmed = url.trim();
  if (!trimmed) return;
  let res: Response;
  try {
    res = await fetch('/api/external/open', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url: trimmed }),
    });
  } catch {
    // Network failure only: fall back to the browser for direct web sessions.
    window.open(trimmed, '_blank', 'noopener,noreferrer');
    return;
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    // Backend rejected the URL: never fall back to window.open.
    console.warn(data.error || 'Blocked external URL.');
    return;
  }
  if (data.desktop) return;
  window.open(trimmed, '_blank', 'noopener,noreferrer');
}
