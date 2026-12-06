export const CODEX_CHAT_RUNTIME = 'codex-app-server' as const;

export interface Conversation {
  id: string;
  title: string;
  archived: number;
  runtime?: '' | typeof CODEX_CHAT_RUNTIME;
  resume_model?: string | null;
  project_id?: string;
  pinned?: number;
  updated_at: string;
}

export interface AiProject {
  id: string;
  name: string;
  source_type: 'local' | 'ssh';
  folder_path: string;
  vm_id: string;
  created_at?: string;
  updated_at?: string;
}

/** Formats an ISO timestamp for hover message metadata in local weekday + short time format. */
export function formatMessageTimestamp(iso?: string): string {
  if (!iso) return '';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleString(undefined, {
    weekday: 'short',
    hour: 'numeric',
    minute: '2-digit',
  });
}
