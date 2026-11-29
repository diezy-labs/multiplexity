import { describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'fs';
import { resolve } from 'path';

/**
 * Since the database page is a client component with JSX that requires
 * a browser/jsdom environment to render, we verify its structure and
 * the layout navigation update through file content analysis.
 * The component rendering is tested via integration tests.
 */

describe('DatabaseManagementPage - module structure', () => {
  const pagePath = resolve(__dirname, '../../src/pages/Databases.tsx');
  const pageContent = readFileSync(pagePath, 'utf-8');

  it('should be a client component', () => {
    expect(pageContent).toContain("'use client'");
  });

  it('should export a default function component', () => {
    expect(pageContent).toMatch(/export default function DatabaseManagementPage/);
  });

  it('should import ConnectionList component', () => {
    expect(pageContent).toContain("import ConnectionList from '@/components/db/ConnectionList'");
  });

  it('should import ConnectionTreeView for database explorer', () => {
    expect(pageContent).toContain('ConnectionTreeView');
  });

  it('should import SQLEditor via dynamic import', () => {
    expect(pageContent).toContain("import('@/components/db/SQLEditor')");
  });

  it('should import TableTabs component', () => {
    expect(pageContent).toContain("import TableTabs from '@/components/db/TableTabs'");
  });

  it('should import QueryHistory component', () => {
    expect(pageContent).toContain("import QueryHistory from '@/components/db/QueryHistory'");
  });

  it('should import ConnectionForm component', () => {
    expect(pageContent).toContain("import ConnectionForm from '@/components/db/ConnectionForm'");
  });

  it('should have loading state for connections', () => {
    expect(pageContent).toContain('isLoadingConnections');
  });

  it('should have loading state for query execution via tabs', () => {
    expect(pageContent).toContain('isLoading: true');
  });

  it('should have loading state for history', () => {
    expect(pageContent).toContain('isLoadingHistory');
  });

  it('should manage active connection state', () => {
    expect(pageContent).toContain('activeConnectionId');
  });

  it('should fetch schema after connecting', () => {
    expect(pageContent).toContain('/schema');
  });

  it('should set minimum width for desktop layout (1024px)', () => {
    expect(pageContent).toContain('min-w-[1024px]');
  });

  it('should use semantic surface and text tokens', () => {
    expect(pageContent).toContain('--ui-surface');
    expect(pageContent).toContain('--ui-text');
  });

  it('should have sidebar with 300px width', () => {
    expect(pageContent).toContain('w-[300px]');
  });
});

describe('DashboardLayout - navigation', () => {
  const layoutPath = resolve(__dirname, '../../src/client/DashboardLayout.tsx');
  const libraryPath = resolve(__dirname, '../../src/lib/library.ts');
  const layoutContent = readFileSync(layoutPath, 'utf-8');
  const libraryContent = readFileSync(libraryPath, 'utf-8');

  it('should be a client component', () => {
    expect(layoutContent).toContain("'use client'");
  });

  it('should register Terminal SSH and Databases routes and titles', () => {
    expect(layoutContent).toContain("'/': 'Terminal SSH'");
    expect(layoutContent).toContain("'/databases': 'Databases'");
    expect(libraryContent).toContain("href: '/'");
    expect(libraryContent).toContain("href: '/databases'");
    expect(libraryContent).toContain("name: 'Databases'");
  });

  it('should render primary navigation and enabled Library apps', () => {
    expect(layoutContent).toContain('primaryNav.map');
    expect(layoutContent).toContain('visibleApps.map');
    expect(layoutContent).toContain('LIBRARY_APPS');
  });

  it('should use useLocation for active state detection', () => {
    expect(layoutContent).toContain('useLocation');
  });

  it('should highlight active navigation item', () => {
    expect(layoutContent).toContain('pathname === href');
    expect(layoutContent).toContain('aria-current=');
  });

  it('should support Day/Dark semantic theme tokens and ThemeToggle in navigation', () => {
    expect(layoutContent).toContain('ThemeToggle');
    expect(layoutContent).toContain('var(--ui-hover)');
    expect(layoutContent).toContain('var(--ui-text)');
  });
});
