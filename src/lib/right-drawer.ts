export type RightDrawerSource = 'summary' | 'workspace' | 'snippets' | 'chat';

export const RIGHT_DRAWER_OPEN_EVENT = 'multiplexity:right-drawer-open';

export function announceRightDrawerOpen(source: RightDrawerSource): void {
  window.dispatchEvent(
    new CustomEvent<{ source: RightDrawerSource }>(RIGHT_DRAWER_OPEN_EVENT, {
      detail: { source },
    }),
  );
}
