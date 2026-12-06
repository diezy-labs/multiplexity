import { clampWorkspaceWidth, WORKSPACE_WIDTH } from '@/lib/ai/workspace-tabs';

export default function ChatWorkspaceDivider({ controls, width, onResize }: {
  controls: string;
  width: number;
  onResize: (width: number) => void;
}) {
  return <div className="chat-tools-divider" role="separator" aria-label="Resize workspace tabs"
    aria-controls={controls} aria-orientation="vertical" tabIndex={0}
    aria-valuemin={WORKSPACE_WIDTH.min} aria-valuemax={WORKSPACE_WIDTH.max} aria-valuenow={width}
    onKeyDown={event => {
      const widthByKey: Record<string, number> = {
        ArrowLeft: width + 3, ArrowRight: width - 3, Home: WORKSPACE_WIDTH.min, End: WORKSPACE_WIDTH.max,
      };
      const next = widthByKey[event.key];
      if (!Number.isFinite(next)) return;
      event.preventDefault();
      onResize(clampWorkspaceWidth(next));
    }}
    onPointerDown={event => {
      if (event.button !== 0) return;
      event.currentTarget.setPointerCapture(event.pointerId);
    }}
    onPointerMove={event => {
      if (!event.currentTarget.hasPointerCapture(event.pointerId)) return;
      const bounds = event.currentTarget.parentElement?.getBoundingClientRect();
      if (bounds?.width) onResize(clampWorkspaceWidth(100 * (bounds.right - event.clientX) / bounds.width));
    }} />;
}
