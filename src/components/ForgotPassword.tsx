'use client';
import Dialog from './Dialog';
export default function ForgotPassword({ onClose }: { initialUsername: string; onClose: () => void }) {
  return <Dialog title="Account Recovery" onClose={onClose}><p className="text-sm text-[var(--ui-text-muted)]">Windows Hello recovery is disabled. Sign in with your account password.</p></Dialog>;
}
