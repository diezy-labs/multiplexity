'use client';
import ActionIcon from '@/components/ActionIcon';
import { useState, useEffect, useRef, lazy, Suspense } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { AppIcon, Skeleton, SnackbarProvider, Tooltip, useSnackbar, type SnackbarEvictInfo } from '@/components/ui';
import { ThemeToggle } from '@/components/ThemeToggle';
import type { McpIconName } from '@/lib/icons/mcp-icons';
import { useLibraryApps } from '@/components/LibraryProvider';
import { LIBRARY_APPS, launchUrl } from '@/lib/library';
import { signOut } from '@/client/auth';
import AppearanceProvider from '@/components/AppearanceProvider';
import { announceRightDrawerOpen, RIGHT_DRAWER_OPEN_EVENT, type RightDrawerSource } from '@/lib/right-drawer';
import PageHeader, { PageActionsContext, PageTitleExtraContext } from '@/components/PageHeader';
import BrandMark from '@/components/BrandMark';
import ConnectionBanner from '@/components/ConnectionBanner';
import NotificationBell from '@/components/notifications/NotificationBell';
import NotificationPanel from '@/components/notifications/NotificationPanel';
import { useNotifications } from '@/lib/notifications/useNotifications';
import { isSafeTargetUrl } from '@/lib/notifications/targetUrl';
import { parseCreatedAt } from '@/components/notifications/NotificationItem';
import type { AppNotification } from '@/lib/notifications/types';

const ChatWorkspace = lazy(() => import('@/components/ChatWorkspace'));
const SnippetPanel = lazy(() => import('@/components/SnippetPanel'));

const primaryNav: { href: string; label: string; icon: McpIconName }[] = [
  { href: '/', label: 'Terminal SSH', icon: 'command-line' },
  { href: '/investigate', label: 'Investigate', icon: 'search' },
  { href: '/chat', label: 'Chat', icon: 'chats' },
  { href: '/workspace', label: 'Workspace', icon: 'workspace' },
  { href: '/library', label: 'Library', icon: 'library' },
];

const activityNav: { href: string; label: string; icon: McpIconName } = {
  href: '/activity',
  label: 'Activity',
  icon: 'activity',
};

const TOAST_MAX_AGE_MS = 60_000;

type NotifyFn = ReturnType<typeof useSnackbar>['notify'];

/** Hands the Snackbar `notify` of the provider below to the layout, which sits above the provider. */
function ToastBridge({ notifyRef }: { notifyRef: { current: NotifyFn | null } }) {
  const { notify } = useSnackbar();
  notifyRef.current = notify;
  return null;
}

export default function DashboardLayout({ children }: { children: React.ReactNode }) {
  const { pathname, search } = useLocation();
  const { data } = useLibraryApps();
  const visibleApps = LIBRARY_APPS.filter(app => data?.apps[app.id]?.enabled && app.id !== 'vm-machines');
  const libraryAppId = new URLSearchParams(search).get('app');
  const activeLibraryShortcut = pathname === '/library' && visibleApps.some(app => app.id === libraryAppId && !('href' in app));
  const [open, setOpen] = useState(false);
  const [collapsed, setCollapsed] = useState(false);
  const [dock, setDock] = useState<'snippets' | 'chat' | 'notifications' | null>(null);
  const navigate = useNavigate();
  const notifyRef = useRef<NotifyFn | null>(null);
  const toastNotificationIds = useRef(new Map<number, string>());
  const pathnameRef = useRef(pathname);
  pathnameRef.current = pathname;
  const notifications = useNotifications({
    onIncoming: notification => {
      // The server decides per prefs and DND; rows without `delivery` (replay) never toast.
      if (!notification.delivery?.toast) return;
      // Only background warnings and criticals toast; an agent answer is never toasted while Chat is open.
      if (notification.severity !== 'warning' && notification.severity !== 'critical') return;
      if (notification.category === 'agent' && pathnameRef.current === '/chat') return;
      if (Date.now() - parseCreatedAt(notification.createdAt) > TOAST_MAX_AGE_MS) return;
      const toastId = notifyRef.current?.({
        message: notification.title,
        tone: notification.severity === 'critical' ? 'danger' : 'warning',
      });
      if (toastId) toastNotificationIds.current.set(toastId, notification.id);
    },
  });
  const itemsRef = useRef(notifications.items);
  itemsRef.current = notifications.items;
  const refreshNotifications = notifications.refresh;

  // An evicted toast must stay findable: reload the inbox if its notification is missing from it.
  function onEvict(info: SnackbarEvictInfo) {
    const notificationId = toastNotificationIds.current.get(info.id);
    toastNotificationIds.current.delete(info.id);
    if (notificationId && !itemsRef.current.some(item => item.id === notificationId)) void refreshNotifications();
  }

  function openNotification(notification: AppNotification) {
    void notifications.markRead(notification.id, true);
    if (!isSafeTargetUrl(notification.targetUrl)) return;
    navigate(notification.targetUrl);
    setDock(null);
  }

  const unreadCount = notifications.unreadCount;
  useEffect(() => {
    const base = document.title.replace(/^\(\d+\+?\) /, '');
    document.title = unreadCount > 0 ? `(${unreadCount > 99 ? '99+' : unreadCount}) ${base}` : base;
    return () => {
      document.title = base;
    };
  }, [unreadCount]);
  const isChatPage = pathname === '/chat';
  const activeDock = isChatPage && dock === 'chat' ? null : dock;
  const [actionsTarget, setActionsTarget] = useState<HTMLDivElement | null>(null);
  const [titleExtraTarget, setTitleExtraTarget] = useState<HTMLDivElement | null>(null);

  function toggleDock(next: 'snippets' | 'chat' | 'notifications') {
    const target = activeDock === next ? null : next;
    setDock(target);
    if (target && target !== 'notifications') announceRightDrawerOpen(target);
  }

  useEffect(() => {
    const onDrawerOpen = (event: Event) => {
      const source = (event as CustomEvent<{ source?: RightDrawerSource }>).detail?.source;
      if (source === 'summary' || source === 'workspace') {
        setDock(null);
      }
    };
    window.addEventListener(RIGHT_DRAWER_OPEN_EVENT, onDrawerOpen);
    return () => window.removeEventListener(RIGHT_DRAWER_OPEN_EVENT, onDrawerOpen);
  }, []);

  useEffect(() => {
    if (!open && !activeDock) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      if (activeDock) setDock(null);
      else if (open) setOpen(false);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, activeDock]);

  const title =
    ({
      '/': 'Terminal SSH',
      '/investigate': 'Investigate',
      '/chat': 'Chat',
      '/code-review': 'Code Review',
      '/library': 'Library',
      '/workspace': 'Workspace',
      '/artifacts': 'Workspace',
      '/activity': 'Activity',
      '/databases': 'Databases',
      '/konga': 'Konga',
      '/openshift': 'OpenShift',
      '/confluent': 'Confluent',
      '/board': 'Work Board',
      '/settings': 'Settings',
    } as Record<string, string>)[pathname] || 'Multiplexity';

  const navClass = (active: boolean) =>
    `flex items-center gap-3 min-h-[36px] px-2.5 py-2 rounded-xl text-[13px] transition-colors ${
      active
        ? 'bg-[var(--ui-hover)] text-[var(--ui-text)] font-semibold'
        : 'text-[var(--ui-text-secondary,var(--ui-text-muted))] hover:bg-[var(--ui-hover)] hover:text-[var(--ui-text)]'
    }`;

  return (
    <SnackbarProvider onEvict={onEvict} defaultDurationMs={notifications.toastDurationMs ?? undefined}>
      <ToastBridge notifyRef={notifyRef} />
      <PageActionsContext.Provider value={actionsTarget}>
        <PageTitleExtraContext.Provider value={titleExtraTarget}>
        <div
          className="h-dvh flex overflow-hidden bg-[var(--ui-canvas)] text-[var(--ui-text)] app-shell reveal-container"
          data-reveal-mobile={open ? 'open' : 'closed'}
        >
          <AppearanceProvider />
          <aside
            className={`app-reveal-menu flex flex-col border-r border-[color-mix(in_srgb,var(--ui-border)_58%,transparent)] bg-[var(--ui-surface-elevated)] lg:static ${
              collapsed ? 'lg:w-14' : 'lg:w-52'
            } w-52 shrink-0`}
          >
            <div className="h-14 shrink-0 flex items-center justify-between px-3 border-b border-[color-mix(in_srgb,var(--ui-border)_58%,transparent)]">
              {!collapsed && (
                <span className="inline-flex items-center gap-2 font-semibold text-sm tracking-tight">
                  <BrandMark />
                  Multiplexity
                </span>
              )}
              <button
                type="button"
                onClick={() => setCollapsed(value => !value)}
                aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
                className="hidden lg:flex icon-action"
              >
                <AppIcon name={collapsed ? 'sidebar-open' : 'sidebar-close'} size={18} />
              </button>
              <button
                type="button"
                aria-label="Close sidebar"
                onClick={() => setOpen(false)}
                className="lg:hidden icon-action"
              >
                <AppIcon name="x" size={16} />
              </button>
            </div>
            <nav aria-label="Main navigation" className="p-2 space-y-0.5 flex-1 overflow-y-auto">
              {primaryNav.map(({ href, label, icon }) => {
                const active = (pathname === href && !activeLibraryShortcut) || (href === '/workspace' && pathname === '/artifacts');
                return (
                  <Link
                    key={href}
                    to={href}
                    title={label}
                    aria-current={active ? 'page' : undefined}
                    onClick={() => setOpen(false)}
                    className={navClass(active)}
                  >
                    <AppIcon
                      name={icon}
                      size={18}
                      className={active ? 'text-[var(--custom-accent,var(--ui-brand))]' : 'opacity-80'}
                    />
                    {!collapsed && <span>{label}</span>}
                  </Link>
                );
              })}
              {!!visibleApps.length && (
                <div className="border-t border-[color-mix(in_srgb,var(--ui-border)_58%,transparent)] pt-2 mt-2 space-y-0.5">
                  {!collapsed && (
                    <p className="px-2.5 pb-1 text-[11px] font-semibold tracking-wide text-[var(--ui-text-muted)]">
                      Apps
                    </p>
                  )}
                  {visibleApps.map(app => {
                    const href = launchUrl(app, data!.apps[app.id]);
                    const active = 'href' in app ? pathname === app.href : pathname === '/library' && libraryAppId === app.id;
                    return (
                      <Link
                        key={app.id}
                        to={href}
                        title={app.name}
                        aria-current={active ? 'page' : undefined}
                        onClick={() => setOpen(false)}
                        className={navClass(active)}
                      >
                        <AppIcon name={app.icon} size={18} className={active ? 'text-[var(--custom-accent,var(--ui-brand))]' : 'opacity-85'} />
                        {!collapsed && <span>{app.name}</span>}
                      </Link>
                    );
                  })}
                </div>
              )}
              <Link
                to={activityNav.href}
                title={activityNav.label}
                aria-current={pathname === activityNav.href ? 'page' : undefined}
                onClick={() => setOpen(false)}
                className={navClass(pathname === activityNav.href)}
              >
                <AppIcon
                  name={activityNav.icon}
                  size={18}
                  className={pathname === activityNav.href ? 'text-[var(--custom-accent,var(--ui-brand))]' : 'opacity-80'}
                />
                {!collapsed && <span>{activityNav.label}</span>}
              </Link>
            </nav>
            <div className="p-2 border-t border-[color-mix(in_srgb,var(--ui-border)_58%,transparent)] space-y-1.5">
              <div className={collapsed ? 'flex justify-center' : ''}>
                <ThemeToggle showLabel={!collapsed} />
              </div>
              <Link
                to="/settings"
                title="Settings"
                aria-current={pathname === '/settings' ? 'page' : undefined}
                onClick={() => setOpen(false)}
                className={navClass(pathname === '/settings')}
              >
                <AppIcon
                  name="settings"
                  size={18}
                  className={pathname === '/settings' ? 'text-[var(--custom-accent,var(--ui-brand))]' : 'opacity-80'}
                />
                {!collapsed && <span>Settings</span>}
              </Link>
            </div>
          </aside>
          <div className="app-reveal-pusher flex-1 min-w-0 min-h-0 flex flex-col">
            {open && (
              <button
                type="button"
                aria-label="Close sidebar"
                className="app-reveal-scrim lg:hidden"
                onClick={() => setOpen(false)}
              />
            )}
            <PageHeader
              title={title}
              actionsRef={setActionsTarget}
              titleExtraRef={setTitleExtraTarget}
              onMenu={() => setOpen(true)}
              globalActions={(
                <div aria-label="Top utility actions" className="flex items-center gap-1">
                  <Tooltip content="Snippets" side="bottom">
                    <button
                      type="button"
                      aria-label="Open Snippets"
                      aria-pressed={activeDock === 'snippets'}
                      onClick={() => toggleDock('snippets')}
                      className={`icon-action ${activeDock === 'snippets' ? 'bg-[var(--ui-hover)] text-[var(--custom-accent,var(--ui-brand))]' : ''}`}
                    >
                      <AppIcon name="code" size={18} />
                    </button>
                  </Tooltip>
                  {!isChatPage && (
                    <Tooltip content="Docked Chat" side="bottom">
                      <button
                        type="button"
                        aria-label="Open Docked Chat"
                        aria-pressed={activeDock === 'chat'}
                        onClick={() => toggleDock('chat')}
                        className={`icon-action ${activeDock === 'chat' ? 'bg-[var(--ui-hover)] text-[var(--custom-accent,var(--ui-brand))]' : ''}`}
                      >
                        <AppIcon name="chats" size={16} />
                      </button>
                    </Tooltip>
                  )}
                  <NotificationBell
                    unreadCount={unreadCount}
                    open={activeDock === 'notifications'}
                    onToggle={() => toggleDock('notifications')}
                  />
                  <Tooltip content="Sign out" side="bottom">
                    <button
                      type="button"
                      aria-label="Sign out"
                      onClick={() => void signOut({ callbackUrl: '/login' })}
                      className="icon-action"
                    >
                      <ActionIcon name="logout" />
                    </button>
                  </Tooltip>
                </div>
              )}
            />
            <ConnectionBanner />
            <div
              className="dock-reveal-stage flex-1 min-h-0 flex relative overflow-hidden"
              data-dock-open={activeDock ?? 'none'}
            >
              <div className="dock-reveal-pusher flex-1 min-w-0 min-h-0 flex flex-col">
                {activeDock && (
                  <button
                    type="button"
                    aria-label="Close right drawer"
                    className="dock-reveal-scrim"
                    onClick={() => setDock(null)}
                  />
                )}
                <main className={`flex-1 min-w-0 min-h-0 ${pathname === '/chat' ? 'overflow-hidden' : 'p-4 md:p-6 overflow-auto'}`}>
                  {children}
                </main>
              </div>
              {activeDock === 'snippets' && (
                <section
                  aria-label="Snippets popup"
                  role="dialog"
                  className="floating-popover-panel dock-reveal-panel"
                >
                  <div className="flex items-center justify-between px-3.5 pt-3 pb-2 border-b border-[var(--ui-border)]">
                    <span className="inline-flex items-center gap-2 text-xs font-medium text-[var(--ui-text-muted)]">
                      <AppIcon name="code" size={14} className="text-[var(--ui-brand)]" />
                      <span className="text-[var(--ui-text)]">Snippets</span>
                    </span>
                    <button
                      type="button"
                      aria-label="Close snippets popup"
                      onClick={() => setDock(null)}
                      className="chat-msg-icon-btn"
                    >
                      <AppIcon name="x-small" size={14} />
                    </button>
                  </div>
                  <div className="flex-1 min-h-0 overflow-y-auto overflow-x-hidden">
                    <Suspense fallback={<div className="p-3"><Skeleton variant="card" label="Loading…" /></div>}>
                      <SnippetPanel />
                    </Suspense>
                  </div>
                </section>
              )}
              {activeDock === 'notifications' && (
                <NotificationPanel
                  notifications={notifications}
                  onClose={() => setDock(null)}
                  onOpenItem={openNotification}
                />
              )}
              {activeDock === 'chat' && (
                <aside
                  aria-label="Docked Chat popup"
                  className="floating-popover-panel floating-popover-chat dock-reveal-panel"
                >
                  <div className="flex justify-between items-center px-3.5 py-2.5 border-b border-[var(--ui-border)]">
                    <span className="inline-flex items-center gap-2 text-xs font-semibold">
                      <AppIcon name="chats" size={14} className="text-[var(--ui-brand)]" />
                      <span>Chat</span>
                    </span>
                    <button type="button" aria-label="Close right panel" onClick={() => setDock(null)} className="chat-msg-icon-btn">
                      <AppIcon name="x" size={14} />
                    </button>
                  </div>
                  <div className="flex-1 min-h-0">
                    <Suspense fallback={<div className="p-3"><Skeleton variant="card" label="Loading…" /></div>}>
                      <ChatWorkspace embedded />
                    </Suspense>
                  </div>
                </aside>
              )}
            </div>
          </div>
        </div>
        </PageTitleExtraContext.Provider>
      </PageActionsContext.Provider>
    </SnackbarProvider>
  );
}
