'use client';
import { useSearchParams } from 'react-router-dom';
import ConfirmDialog from '@/components/ConfirmDialog';
import { PageActions } from '@/components/PageHeader';


import { useState, useCallback, useEffect, useMemo } from 'react';
import { lazy } from 'react';
import ConnectionList from '@/components/db/ConnectionList';
import QueryHistory from '@/components/db/QueryHistory';
import ConnectionForm from '@/components/db/ConnectionForm';
import TableTabs from '@/components/db/TableTabs';
import type { TableTab } from '@/components/db/TableTabs';
import type { ConnectionItem } from '@/components/db/ConnectionList';
import {
  formatTableQualifiedSql,
  getDistinctSchemas,
  normalizeTableEntries,
  type ColumnInfo,
  type TableEntry,
} from '@/components/db/database-tree-utils';
import type { QueryHistoryEntry } from '@/components/db/QueryHistory';
import Select from '@/components/Select';
import { AppIcon, Badge, Button, Card, PanelTabs } from '@/components/ui';
import type { ConnectionFormData, ConnectionFormInitialData } from '@/components/db/ConnectionForm';

const SQLEditor = lazy(() => import('@/components/db/SQLEditor'));

/** State for the active panel in the main area */
type MainPanel = 'results' | 'history';

function errMsg(err: unknown, fallback: string): string {
  return err instanceof Error ? err.message : fallback;
}

export default function DatabaseManagementPage() {
  // Connection state
  const [connections, setConnections] = useState<ConnectionItem[]>([]);
  const [activeConnectionId, setActiveConnectionId] = useState<string | null>(null);
  const activeConnection = useMemo(
    () => connections.find((c) => c.id === activeConnectionId) ?? null,
    [connections, activeConnectionId],
  );
  const [isLoadingConnections, setIsLoadingConnections] = useState(false);
  const storedReadOnly = activeConnection?.readOnly ?? true;

  // Connection form state
  const [params] = useSearchParams();
  const connectFromLibrary = params.get('connect') === '1';
  const [showConnectionForm, setShowConnectionForm] = useState(connectFromLibrary);
  const [editConnectionId, setEditConnectionId] = useState<string | null>(null);
  const editingConnection = useMemo(() => {
    const c = connections.find((item) => item.id === editConnectionId);
    return c
      ? {
          dbType: c.dbType as ConnectionFormInitialData['dbType'],
          host: c.host,
          port: c.port,
          username: c.username,
          sslMode: c.sslMode ?? '',
          readOnly: c.readOnly ?? true,
          environment: c.environment ?? '',
        }
      : undefined;
  }, [connections, editConnectionId]);

  // Database tree state — grouped by connection ID
  const [connectionDatabases, setConnectionDatabases] = useState<Record<string, string[]>>({});
  const [tables, setTables] = useState<Record<string, string[]>>({});
  const [tableEntries, setTableEntries] = useState<Record<string, TableEntry[]>>({});
  const [selectedSchemas, setSelectedSchemas] = useState<Record<string, string>>({});
  const [tabSchemas, setTabSchemas] = useState<Record<string, string>>({});
  const [tableStructure, setTableStructure] = useState<Record<string, ColumnInfo[]>>({});
  const [accessDenied, setAccessDenied] = useState<string[]>([]);
  const [treeLoading, setTreeLoading] = useState<Record<string, boolean>>({});

  // Query state
  const [sqlValue, setSqlValue] = useState('');
  const [readOnly, setReadOnly] = useState(true);
  const [queryTabCounter, setQueryTabCounter] = useState(0);

  // History state
  const [queryHistory, setQueryHistory] = useState<QueryHistoryEntry[]>([]);
  const [isLoadingHistory, setIsLoadingHistory] = useState(false);

  // UI state
  const [activePanel, setActivePanel] = useState<MainPanel>('results');
  const [treeSearchQuery, setTreeSearchQuery] = useState('');
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);

  // Table tabs state
  const [tableTabs, setTableTabs] = useState<TableTab[]>([]);
  const [activeTabId, setActiveTabId] = useState<string | null>(null);

  // Confirmation modal state
  const [confirmQuery, setConfirmQuery] = useState<{ sql: string; selectedText?: string } | null>(null);

  // Table action picker state
  const [tableActionPicker, setTableActionPicker] = useState<{ connId: string; dbName: string; tableName: string; schemaName?: string } | null>(null);

  // Error state
  const [apiError, setApiError] = useState<string | null>(null);

  // Build schema for SQL autocomplete from loaded table structures
  const editorSchema = useMemo(() => {
    const schema: Record<string, Record<string, readonly string[]>> = {};

    // Build from tableStructure: key = "connId.dbName.tableName"
    for (const [key, columns] of Object.entries(tableStructure)) {
      // Find the connId by checking which connection this belongs to
      const colNames = columns.map((col) => col.name);

      for (const connId of Object.keys(connectionDatabases)) {
        if (key.startsWith(`${connId}.`)) {
          const rest = key.slice(connId.length + 1); // "dbName.tableName"
          const dotIdx = rest.indexOf('.');
          if (dotIdx !== -1) {
            const dbName = rest.slice(0, dotIdx);
            const tableName = rest.slice(dotIdx + 1);

            if (!schema[dbName]) schema[dbName] = {};
            schema[dbName][tableName] = colNames;
          }
          break;
        }
      }
    }

    // Add tables without columns from tables state: key = "connId.dbName"
    for (const [key, tableList] of Object.entries(tables)) {
      for (const connId of Object.keys(connectionDatabases)) {
        if (key.startsWith(`${connId}.`)) {
          const dbName = key.slice(connId.length + 1);
          if (!schema[dbName]) schema[dbName] = {};
          for (const tableName of tableList) {
            if (!schema[dbName][tableName]) {
              schema[dbName][tableName] = [];
            }
          }
          break;
        }
      }
    }

    return schema;
  }, [tableStructure, tables, connectionDatabases]);

  // --- Fetch status for a single connection ---
  const fetchConnectionStatus = useCallback(async (id: string): Promise<ConnectionItem['status']> => {
    try {
      const res = await fetch(`/api/databases/${id}/status`);
      if (!res.ok) return 'disconnected';
      const data = await res.json();
      return data.status || 'disconnected';
    } catch {
      return 'disconnected';
    }
  }, []);

  // --- Fetch statuses for all connections and update state ---
  const fetchAllStatuses = useCallback(async (conns: ConnectionItem[]) => {
    if (conns.length === 0) return;

    const statusResults = await Promise.allSettled(
      conns.map(async (conn) => ({
        id: conn.id,
        status: await fetchConnectionStatus(conn.id),
      }))
    );

    setConnections((prev) =>
      prev.map((conn) => {
        const result = statusResults.find(
          (r) => r.status === 'fulfilled' && r.value.id === conn.id
        );
        if (result && result.status === 'fulfilled') {
          return { ...conn, status: result.value.status };
        }
        return conn;
      })
    );
  }, [fetchConnectionStatus]);

  // --- Load connections on mount ---
  const fetchConnections = useCallback(async () => {
    setIsLoadingConnections(true);
    setApiError(null);
    try {
      const res = await fetch('/api/databases');
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error(data.error || 'Failed to load connections');
      }
      const data = await res.json();
      const loadedConnections: ConnectionItem[] = (data as ConnectionItem[]).map((c) => ({
        id: c.id,
        label: c.label,
        dbType: c.dbType,
        host: c.host,
        port: c.port,
        username: c.username,
        status: c.status || 'disconnected',
        readOnly: c.readOnly ?? true,
        environment: c.environment ?? '',
        sslMode: c.sslMode ?? '',
      }));
      setConnections(loadedConnections);
      // Fetch actual statuses for all connections after loading the list
      fetchAllStatuses(loadedConnections);
    } catch (err: unknown) {
      setApiError(errMsg(err, 'Failed to load connections'));
    } finally {
      setIsLoadingConnections(false);
    }
  }, [fetchAllStatuses]);

  // --- Load VMs for the form ---
  // (VM selection removed from database form)

  useEffect(() => {
    fetchConnections();
  }, [fetchConnections]);

  // --- Connection handlers ---
  const handleConnect = useCallback(async (id: string) => {
    setApiError(null);
    setActiveConnectionId(id);
    try {
      const res = await fetch(`/api/databases/${id}/connect`, { method: 'POST' });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error(data.error || 'Failed to connect');
      }
      // Update status to connected
      setConnections((prev) =>
        prev.map((c) => (c.id === id ? { ...c, status: 'connected' as const } : c))
      );
      // Fetch database list after successful connection
      try {
        const schemaRes = await fetch(`/api/databases/${id}/schema`);
        if (schemaRes.ok) {
          const schemaData = await schemaRes.json();
          setConnectionDatabases((prev) => ({ ...prev, [id]: schemaData.databases || [] }));
        }
      } catch {
        // Silently fail — tree will just be empty
      }
    } catch (err: unknown) {
      setApiError(errMsg(err, 'Failed to connect'));
      setActiveConnectionId(null);
    }
  }, []);

  const handleDisconnect = useCallback(async (id: string) => {
    setApiError(null);
    try {
      const res = await fetch(`/api/databases/${id}/disconnect`, { method: 'POST' });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error(data.error || 'Failed to disconnect');
      }
      // Update status to disconnected
      setConnections((prev) =>
        prev.map((c) => (c.id === id ? { ...c, status: 'disconnected' as const } : c))
      );
      if (activeConnectionId === id) {
        setActiveConnectionId(null);
      }
      // Clean up tree data for this connection
      setConnectionDatabases((prev) => {
        const next = { ...prev };
        delete next[id];
        return next;
      });
    } catch (err: unknown) {
      setApiError(errMsg(err, 'Failed to disconnect'));
    }
  }, [activeConnectionId]);

  const handleEdit = useCallback((id: string) => {
    setEditConnectionId(id);
    setShowConnectionForm(true);
  }, []);

  // Wire to DELETE /api/databases/[id]
  const handleDelete = useCallback(async (id: string) => {
    setApiError(null);
    try {
      const res = await fetch(`/api/databases/${id}`, { method: 'DELETE' });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error(data.error || 'Failed to delete connection');
      }
      // Remove from local state
      setConnections((prev) => prev.filter((c) => c.id !== id));
      window.dispatchEvent(new Event("library-apps-changed"));
      if (activeConnectionId === id) {
        setActiveConnectionId(null);
      }
      // Clean up tree data for this connection
      setConnectionDatabases((prev) => {
        const next = { ...prev };
        delete next[id];
        return next;
      });
    } catch (err: unknown) {
      setApiError(errMsg(err, 'Failed to delete connection'));
    }
  }, [activeConnectionId]);

  // Wire to POST /api/databases (create) or PUT /api/databases/[id] (edit)
  const handleConnectionFormSubmit = useCallback(async (data: ConnectionFormData) => {
    setApiError(null);
    try {
      const isEdit = !!editConnectionId;
      const url = isEdit ? `/api/databases/${editConnectionId}` : '/api/databases';
      const method = isEdit ? 'PUT' : 'POST';

      const body: Record<string, unknown> = {
        dbType: data.dbType,
        host: data.host,
        port: data.port,
        username: data.username,
        sslMode: data.sslMode ?? '',
        readOnly: data.readOnly ?? true,
        environment: data.environment ?? '',
      };
      // Only include password if provided (edit mode allows blank to keep current)
      if (data.password) {
        body.password = data.password;
      }

      const res = await fetch(url, {
        method,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });

      if (!res.ok) {
        const errData = await res.json().catch(() => ({}));
        throw new Error(errData.error || `Failed to ${isEdit ? 'update' : 'create'} connection`);
      }

      setShowConnectionForm(false);
      setEditConnectionId(null);
      window.dispatchEvent(new Event("library-apps-changed"));
      // Refresh the connections list to show the new/updated connection
      await fetchConnections();
    } catch (err: unknown) {
      setApiError(errMsg(err, 'Failed to save connection'));
    }
  }, [editConnectionId, fetchConnections]);

  const handleConnectionFormCancel = useCallback(() => {
    setShowConnectionForm(false);
    setEditConnectionId(null);
  }, []);

  // --- Tree view handlers ---
  const handleExpandConnection = useCallback(async (connId: string) => {
    // If we already have databases for this connection, don't refetch
    if (connectionDatabases[connId]) return;
    setTreeLoading((prev) => ({ ...prev, [connId]: true }));
    try {
      const res = await fetch(`/api/databases/${connId}/schema`);
      if (res.ok) {
        const data = await res.json();
        setConnectionDatabases((prev) => ({ ...prev, [connId]: data.databases || [] }));
      }
    } catch {
      // Silently fail
    } finally {
      setTreeLoading((prev) => ({ ...prev, [connId]: false }));
    }
  }, [connectionDatabases]);

  const handleExpandDatabaseForConn = useCallback(async (connId: string, dbName: string) => {
    setActiveConnectionId(connId);
    const key = `${connId}.${dbName}`;
    setTreeLoading((prev) => ({ ...prev, [key]: true }));
    try {
      const res = await fetch(`/api/databases/${connId}/schema/${encodeURIComponent(dbName)}`);
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        if (data.error?.toLowerCase().includes('access denied')) {
          setAccessDenied((prev) => [...prev, key]);
        } else {
          setApiError(data.error || 'Failed to load tables');
        }
        return;
      }
      const entries = normalizeTableEntries(data.tables);
      setTableEntries((prev) => ({ ...prev, [key]: entries }));
      setTables((prev) => ({
        ...prev,
        [key]: entries.map((e) => (e.schema && e.schema !== 'public' ? `${e.schema}.${e.name}` : e.name)),
      }));
    } catch (err: unknown) {
      setApiError(errMsg(err, 'Failed to load tables'));
    } finally {
      setTreeLoading((prev) => ({ ...prev, [key]: false }));
    }
  }, []);

  const handleExpandTableForConn = useCallback(async (connId: string, dbName: string, tableName: string, schemaName?: string) => {
    setActiveConnectionId(connId);
    const qualified = schemaName ? `${schemaName}.${tableName}` : tableName;
    const key = `${connId}.${dbName}.${qualified}`;
    setTreeLoading((prev) => ({ ...prev, [key]: true }));
    try {
      const schemaQuery = schemaName ? `?schema=${encodeURIComponent(schemaName)}` : '';
      const res = await fetch(
        `/api/databases/${connId}/schema/${encodeURIComponent(dbName)}/${encodeURIComponent(tableName)}${schemaQuery}`
      );
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        setApiError(data.error || 'Failed to load columns');
        return;
      }
      const data = await res.json();
      setTableStructure((prev) => ({ ...prev, [key]: data.columns || [] }));
    } catch (err: unknown) {
      setApiError(errMsg(err, 'Failed to load columns'));
    } finally {
      setTreeLoading((prev) => ({ ...prev, [key]: false }));
    }
  }, []);

  // --- Fetch query history ---
  const fetchHistory = useCallback(async () => {
    if (!activeConnectionId) return;
    setIsLoadingHistory(true);
    try {
      const res = await fetch(`/api/databases/${activeConnectionId}/history`);
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error(data.error || 'Failed to load history');
      }
      const data = await res.json();
      setQueryHistory(data);
    } catch {
      // Silently fail — history panel will just be empty
    } finally {
      setIsLoadingHistory(false);
    }
  }, [activeConnectionId]);

  // Load history when active connection changes
  useEffect(() => {
    if (activeConnectionId) {
      fetchHistory();
    } else {
      setQueryHistory([]);
    }
  }, [activeConnectionId, fetchHistory]);

  // --- Query handlers ---
  const handlePreviewTable = useCallback(async (connId: string, dbName: string, tableName: string, schemaName?: string) => {
    const qualified = schemaName && schemaName !== 'public' ? `${schemaName}.${tableName}` : tableName;
    const tabId = `${connId}.${dbName}.${qualified}`;

    // If tab already exists, just switch to it
    const existingTab = tableTabs.find((t) => t.id === tabId);
    if (existingTab) {
      setActiveTabId(tabId);
      setActivePanel('results');
      return;
    }

    // Show action picker
    setTableActionPicker({ connId, dbName, tableName, schemaName });
  }, [tableTabs]);

  const handleViewTableData = useCallback(async () => {
    if (!tableActionPicker) return;
    const { connId, dbName, tableName, schemaName } = tableActionPicker;
    setTableActionPicker(null);

    const qualified = schemaName && schemaName !== 'public' ? `${schemaName}.${tableName}` : tableName;
    const tabId = `${connId}.${dbName}.${qualified}`;
    const newTab: TableTab = {
      id: tabId,
      connId,
      dbName,
      tableName: qualified,
      result: null,
      error: null,
      isLoading: true,
    };

    if (schemaName) {
      setTabSchemas((prev) => ({ ...prev, [tabId]: schemaName }));
    }
    setTableTabs((prev) => [...prev, newTab]);
    setActiveTabId(tabId);
    setActivePanel('results');
    setActiveConnectionId(connId);

    const targetConn = connections.find((c) => c.id === connId);
    const qualifiedSql = formatTableQualifiedSql(targetConn?.dbType || 'mysql', dbName, tableName, schemaName);
    const sql = `SELECT * FROM ${qualifiedSql} LIMIT 300`;
    setSqlValue(sql);

    try {
      const res = await fetch(`/api/databases/${connId}/query`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sql, database: dbName, readOnly: true }),
      });

      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error(data.error || 'Query execution failed');
      }

      const result = await res.json();
      setTableTabs((prev) =>
        prev.map((t) => (t.id === tabId ? { ...t, result, isLoading: false } : t))
      );
    } catch (err: unknown) {
      setTableTabs((prev) =>
        prev.map((t) =>
          t.id === tabId ? { ...t, error: errMsg(err, 'Query execution failed'), isLoading: false } : t
        )
      );
    } finally {
      fetchHistory();
    }
  }, [tableActionPicker, fetchHistory, connections]);

  // DDL modal state
  const [ddlContent, setDdlContent] = useState<{ tableName: string; ddl: string } | null>(null);
  const [ddlLoading, setDdlLoading] = useState(false);

  const handleViewTableDDL = useCallback(async () => {
    if (!tableActionPicker) return;
    const { connId, dbName, tableName, schemaName } = tableActionPicker;
    setTableActionPicker(null);
    setDdlLoading(true);
    const qualifiedLabel = schemaName && schemaName !== 'public' ? `${dbName}.${schemaName}.${tableName}` : `${dbName}.${tableName}`;
    setDdlContent({ tableName: qualifiedLabel, ddl: '' });

    const targetConn = connections.find((c) => c.id === connId);
    const isPg = (targetConn?.dbType || '').toLowerCase().startsWith('postgres');
    const sql = isPg
      ? `SELECT column_name, data_type, is_nullable, column_default FROM information_schema.columns WHERE table_schema = '${(schemaName || 'public').replace(/'/g, "''")}' AND table_name = '${tableName.replace(/'/g, "''")}' ORDER BY ordinal_position`
      : `SHOW CREATE TABLE \`${dbName}\`.\`${tableName}\``;

    try {
      const res = await fetch(`/api/databases/${connId}/query`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sql, database: dbName, readOnly: true }),
      });

      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error(data.error || 'Query execution failed');
      }

      const result = await res.json();
      // SHOW CREATE TABLE returns a row with "Create Table" column
      let ddlText = '';
      if (result.rows && result.rows.length > 0) {
        const row = result.rows[0];
        ddlText = row['Create Table'] || row['Create View'] || JSON.stringify(result.rows, null, 2);
      }
      setDdlContent({ tableName: qualifiedLabel, ddl: ddlText });
    } catch (err: unknown) {
      setDdlContent({ tableName: qualifiedLabel, ddl: `-- Error: ${errMsg(err, 'Failed to load DDL')}` });
    } finally {
      setDdlLoading(false);
    }
  }, [tableActionPicker, connections]);

  const handleCopyDDL = useCallback(() => {
    if (ddlContent?.ddl) {
      navigator.clipboard.writeText(ddlContent.ddl);
    }
  }, [ddlContent]);

  const handleRefreshTab = useCallback(async (tab: TableTab) => {
    const { id: tabId, connId, dbName, tableName } = tab;

    setTableTabs((prev) =>
      prev.map((t) => (t.id === tabId ? { ...t, isLoading: true, error: null } : t))
    );

    const targetConn = connections.find((c) => c.id === connId);
    const schemaName = tabSchemas[tabId];
    const dotIdx = !schemaName && tableName.includes('.') ? tableName.indexOf('.') : -1;
    const resolvedSchema = schemaName || (dotIdx > 0 ? tableName.slice(0, dotIdx) : undefined);
    const rawTable = dotIdx > 0 ? tableName.slice(dotIdx + 1) : tableName;
    const qualifiedSql = formatTableQualifiedSql(targetConn?.dbType || 'mysql', dbName, rawTable, resolvedSchema);
    const sql = `SELECT * FROM ${qualifiedSql} LIMIT 300`;

    try {
      const res = await fetch(`/api/databases/${connId}/query`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sql, database: dbName, readOnly: true }),
      });

      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error(data.error || 'Query execution failed');
      }

      const result = await res.json();
      setTableTabs((prev) =>
        prev.map((t) => (t.id === tabId ? { ...t, result, error: null, isLoading: false } : t))
      );
    } catch (err: unknown) {
      setTableTabs((prev) =>
        prev.map((t) =>
          t.id === tabId ? { ...t, error: errMsg(err, 'Query execution failed'), isLoading: false } : t
        )
      );
    }
  }, [connections, tabSchemas]);

  const handleCloseTab = useCallback((tabId: string) => {
    setTableTabs((prev) => {
      const newTabs = prev.filter((t) => t.id !== tabId);
      // If we closed the active tab, switch to the last remaining tab or null
      if (activeTabId === tabId) {
        const lastTab = newTabs[newTabs.length - 1];
        setActiveTabId(lastTab ? lastTab.id : null);
      }
      return newTabs;
    });
  }, [activeTabId]);

  const handleExportTab = useCallback(async (tab: TableTab) => {
    if (!tab.result) return;
    try {
      const res = await fetch(`/api/databases/${tab.connId}/export`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          columns: tab.result.columns,
          rows: tab.result.rows,
          database: tab.dbName,
        }),
      });

      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error(data.error || 'Export failed');
      }

      const disposition = res.headers.get('Content-Disposition');
      let filename = 'export.csv';
      if (disposition) {
        const match = disposition.match(/filename="?([^"]+)"?/);
        if (match) {
          filename = match[1];
        }
      }

      const blob = await res.blob();
      const url = window.URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      window.URL.revokeObjectURL(url);
    } catch (err: unknown) {
      setApiError(errMsg(err, 'Export failed'));
    }
  }, []);

  // Actually execute the query (called directly or after confirmation)
  const executeQuery = useCallback(async (queryToRun: string) => {
    if (!activeConnectionId) return;

    const counter = queryTabCounter + 1;
    setQueryTabCounter(counter);
    const tabId = `query.${counter}`;

    // Create a new tab for this query result
    const queryLabel = queryToRun.length > 30 ? queryToRun.substring(0, 30) + '...' : queryToRun;
    const newTab: TableTab = {
      id: tabId,
      connId: activeConnectionId,
      dbName: 'Query',
      tableName: queryLabel,
      result: null,
      error: null,
      isLoading: true,
    };

    setTableTabs((prev) => [...prev, newTab]);
    setActiveTabId(tabId);
    setActivePanel('results');

    try {
      const res = await fetch(`/api/databases/${activeConnectionId}/query`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sql: queryToRun, readOnly: readOnly || storedReadOnly }),
      });

      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error(data.error || 'Query execution failed');
      }

      const result = await res.json();
      setTableTabs((prev) =>
        prev.map((t) => (t.id === tabId ? { ...t, result, isLoading: false } : t))
      );
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message || 'Query execution failed' : 'Query execution failed';
      setTableTabs((prev) =>
        prev.map((t) =>
          t.id === tabId ? { ...t, error: message, isLoading: false } : t
        )
      );
    } finally {
      // Auto-refresh history after each execution
      fetchHistory();
    }
  }, [activeConnectionId, fetchHistory, queryTabCounter, readOnly, storedReadOnly]);

  const handleRunQuery = useCallback(async (selectedText?: string) => {
    // If selectedText is empty string, it means nothing was selected — show warning
    if (selectedText !== undefined && selectedText.trim() === '') {
      // Create an error tab for the warning
      const counter = queryTabCounter + 1;
      setQueryTabCounter(counter);
      const tabId = `query.${counter}`;
      const newTab: TableTab = {
        id: tabId,
        connId: activeConnectionId || '',
        dbName: 'Query',
        tableName: `Result #${counter}`,
        result: null,
        error: 'Select a query to run first',
        isLoading: false,
      };
      setTableTabs((prev) => [...prev, newTab]);
      setActiveTabId(tabId);
      setActivePanel('results');
      return;
    }

    const queryToRun = selectedText ? selectedText.trim() : sqlValue.trim();
    if (!queryToRun || !activeConnectionId) return;

    // Check if query is a dangerous mutation (INSERT, UPDATE, DELETE)
    const upperQuery = queryToRun.toUpperCase().trimStart();
    const isDangerous = upperQuery.startsWith('INSERT') || upperQuery.startsWith('UPDATE') || upperQuery.startsWith('DELETE') || upperQuery.startsWith('DROP') || upperQuery.startsWith('ALTER') || upperQuery.startsWith('TRUNCATE');

    if (isDangerous) {
      setConfirmQuery({ sql: queryToRun, selectedText });
      return;
    }

    await executeQuery(queryToRun);
  }, [sqlValue, activeConnectionId, queryTabCounter, executeQuery]);

  const handleCancelExecute = useCallback(() => {
    setConfirmQuery(null);
  }, []);

  // History click fills editor
  const handleSelectHistoryQuery = useCallback((queryText: string) => {
    setSqlValue(queryText);
  }, []);

  // Execute an inline edit UPDATE directly (already confirmed in the cell edit modal)
  const handleExecuteUpdate = useCallback(async (sql: string) => {
    if (!activeConnectionId) return;
    setSqlValue(sql);
    await executeQuery(sql);
  }, [activeConnectionId, executeQuery]);

  return (
    <div className="flex flex-col h-full min-h-0 min-w-[1024px] overflow-hidden">
      {/* Page header */}
      <PageActions>
        <Button
          variant="primary"
          size="sm"
          leadingIcon={<AppIcon name="add-small" size={14} />}
          onClick={() => {
            setEditConnectionId(null);
            setShowConnectionForm(true);
          }}
        >
          Add Connection
        </Button>
      </PageActions>

      {/* API Error display */}
      {apiError && (
        <div role="alert" className="mb-4 flex-shrink-0 p-3 bg-[var(--ui-danger-soft)] border border-[color-mix(in_srgb,var(--ui-danger)_35%,transparent)] rounded-xl flex items-center justify-between">
          <p className="text-xs text-[var(--ui-danger-fg)]">{apiError}</p>
          <button
            type="button"
            onClick={() => setApiError(null)}
            className="text-[var(--ui-danger-fg)] ml-2 icon-action"
            aria-label="Dismiss error"
          >
            <AppIcon name="x" size={14} />
          </button>
        </div>
      )}

      {/* Main layout: sidebar + content */}
      <div
        className="flex-1 min-h-0 db-reveal-shell"
        data-sidebar-open={sidebarCollapsed ? 'false' : 'true'}
      >
        {/* Sidebar toggle button (visible when collapsed) */}
        {sidebarCollapsed && (
          <button
            type="button"
            onClick={() => setSidebarCollapsed(false)}
            className="flex-shrink-0 flex flex-col items-center justify-start pt-3 w-8 bg-[var(--ui-surface)] border border-[var(--ui-border)] rounded-xl hover:bg-[var(--ui-hover)] transition-colors"
            aria-label="Open sidebar"
            title="Open sidebar"
          >
            <AppIcon name="caret-right" size={16} className="text-[var(--ui-text-muted)]" />
            <span className="mt-2 text-[11px] text-[var(--ui-text-muted)] writing-mode-vertical" style={{ writingMode: 'vertical-rl' }}>
              Explorer
            </span>
          </button>
        )}

        {/* Left sidebar */}
        {!sidebarCollapsed && (
          <aside className="w-[300px] db-reveal-aside flex-shrink-0 flex flex-col gap-4 min-h-0 overflow-hidden">
            {/* Collapse button */}
            <div className="flex items-center justify-between flex-shrink-0">
              <span className="text-xs font-semibold text-[var(--ui-text-muted)]">
                Explorer
              </span>
              <button
                type="button"
                onClick={() => setSidebarCollapsed(true)}
                className="icon-action text-[var(--ui-text-muted)]"
                aria-label="Close sidebar"
                title="Close sidebar"
              >
                <AppIcon name="caret-left" size={16} />
              </button>
            </div>

            {/* Connection List */}
            <Card className="p-3 flex-shrink-0 max-h-[200px] overflow-y-auto">
              <h2 className="text-sm font-semibold mb-2">
                Connections
              </h2>
              {isLoadingConnections ? (
                <div className="flex items-center justify-center py-6">
                  <LoadingSpinner />
                  <span className="ml-2 text-sm text-[var(--ui-text-muted)]">
                    Loading connections...
                  </span>
                </div>
              ) : (
                <ConnectionList
                  connections={connections}
                  onConnect={handleConnect}
                  onDisconnect={handleDisconnect}
                  onEdit={handleEdit}
                  onDelete={handleDelete}
                />
              )}
            </Card>

            {/* Database Tree View - grouped by connection */}
            <Card className="flex-1 min-h-0 flex flex-col overflow-hidden">
              <div className="p-3 pb-2 flex-shrink-0">
                <h2 className="text-sm font-semibold mb-2">
                  Database Explorer
                </h2>
                {/* Search input */}
                {connections.filter((c) => c.status === 'connected').length > 0 && (
                  <input
                    type="text"
                    value={treeSearchQuery}
                    onChange={(e) => setTreeSearchQuery(e.target.value)}
                    placeholder="Search databases, tables..."
                    className="ui-field ui-field-sm w-full"
                  />
                )}
              </div>
              <div className="flex-1 overflow-y-auto overflow-x-hidden px-3 pb-3">
                {connections.filter((c) => c.status === 'connected').length > 0 ? (
                  <ConnectionTreeView
                    connections={connections.filter((c) => c.status === 'connected')}
                    connectionDatabases={connectionDatabases}
                    tables={tables}
                    tableEntries={tableEntries}
                    selectedSchemas={selectedSchemas}
                    onSelectSchema={(dbKey, schema) => setSelectedSchemas((prev) => ({ ...prev, [dbKey]: schema }))}
                    tableStructure={tableStructure}
                    accessDenied={accessDenied}
                    treeLoading={treeLoading}
                    activeConnectionId={activeConnectionId}
                    searchQuery={treeSearchQuery}
                    onExpandConnection={handleExpandConnection}
                    onExpandDatabase={handleExpandDatabaseForConn}
                    onExpandTable={handleExpandTableForConn}
                    onPreviewTable={handlePreviewTable}
                    onSelectConnection={(connId) => setActiveConnectionId(connId)}
                  />
                ) : (
                  <p className="text-sm text-[var(--ui-text-muted)] text-center py-4">
                    Connect to a database to browse its schema.
                  </p>
                )}
              </div>
            </Card>
          </aside>
        )}

        {/* Main content area */}
        <div className="db-reveal-pusher flex-1 flex flex-col gap-2 min-w-0 min-h-0">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs px-1">
            <div className="flex items-center gap-2">
              <Badge
                dot
                tone={activeConnection && activeConnection.status === 'connected' ? 'success' : 'neutral'}
              >
                {activeConnection
                  ? `${activeConnection.status === 'connected' ? 'Connected' : activeConnection.status} · ${activeConnection.label || activeConnection.host} (${activeConnection.dbType})`
                  : 'Disconnected'}
              </Badge>
            </div>
            <label className="inline-flex items-center gap-2 cursor-pointer select-none">
              <input
                type="checkbox"
                className="ui-checkbox ui-checkbox-sm"
                checked={readOnly || storedReadOnly}
                disabled={storedReadOnly}
                onChange={(e) => setReadOnly(e.target.checked)}
              />
              <span className="font-medium">Read-Only Query Guard</span>
              <span className="text-[var(--ui-text-muted)]">
                {storedReadOnly
                  ? '(Connection is read-only; edit it to allow writes on a non-production environment)'
                  : readOnly
                    ? '(Writes & DDL blocked at DB session)'
                    : '(Writes enabled, recorded in Activity)'}
              </span>
            </label>
          </div>
          {/* SQL Editor */}
          <div className="flex-shrink-0">
            <SQLEditor
              value={sqlValue}
              onChange={setSqlValue}
              onRun={handleRunQuery}
              disabled={!activeConnectionId}
              schema={editorSchema}
              placeholder={
                activeConnectionId
                  ? 'Enter SQL query...'
                  : 'Connect to a database to run queries'
              }
            />
          </div>

          {/* Results / History panel tabs */}
          <div className="flex-1 flex flex-col min-h-0">
            {/* Tab bar */}
            <PanelTabs
              ariaLabel="Database output"
              className="mb-2 flex-shrink-0"
              value={activePanel}
              onChange={setActivePanel}
              tabs={[
                { id: 'results', label: 'Results', badge: tableTabs.length > 0 ? <Badge className="ml-1">{tableTabs.length}</Badge> : undefined },
                { id: 'history', label: 'History' },
              ]}
            />

            {/* Panel content */}
            <div className="flex-1 overflow-auto min-h-0">
              {activePanel === 'results' && (
                <TableTabs
                  tabs={tableTabs}
                  activeTabId={activeTabId}
                  onSelectTab={setActiveTabId}
                  onCloseTab={handleCloseTab}
                  onRefreshTab={handleRefreshTab}
                  onExport={handleExportTab}
                  onCopyQuery={setSqlValue}
                  onExecuteUpdate={handleExecuteUpdate}
                />
              )}
              {activePanel === 'history' && (
                <QueryHistory
                  entries={queryHistory}
                  onSelectQuery={handleSelectHistoryQuery}
                  isLoading={isLoadingHistory}
                />
              )}
            </div>
          </div>
        </div>
      </div>

      {/* Connection Form Modal */}
      {showConnectionForm && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
          <div
            className="fixed inset-0 bg-black/50 backdrop-blur-[2px]"
            onClick={handleConnectionFormCancel}
            aria-hidden="true"
          />
          <div role="dialog" aria-modal="true" className="relative w-full max-w-md ui-dialog rounded-2xl p-6 max-h-[90vh] overflow-y-auto">
            <div className="flex items-center justify-between mb-4">
              <h2 className="text-lg font-semibold">
                {editConnectionId ? 'Edit Connection' : 'Add Connection'}
              </h2>
              <button
                type="button"
                onClick={handleConnectionFormCancel}
                className="icon-action text-[var(--ui-text-muted)]"
                aria-label="Close"
              >
                <AppIcon name="x" size={18} />
              </button>
            </div>
            <ConnectionForm
              initialData={editingConnection}
              onSubmit={handleConnectionFormSubmit}
              onCancel={handleConnectionFormCancel}
            />
          </div>
        </div>
      )}

      {/* Table Action Picker Modal */}
      {tableActionPicker && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
          <div
            className="fixed inset-0 bg-black/50 backdrop-blur-[2px]"
            onClick={() => setTableActionPicker(null)}
            aria-hidden="true"
          />
          <div role="dialog" aria-modal="true" className="relative w-full max-w-xs ui-dialog rounded-2xl p-5">
            <h3 className="text-sm font-semibold mb-1">
              {tableActionPicker.tableName}
            </h3>
            <p className="text-xs text-[var(--ui-text-muted)] mb-4">
              {tableActionPicker.dbName}
            </p>
            <div className="space-y-2">
              <button
                type="button"
                onClick={handleViewTableData}
                className="w-full flex items-center gap-3 px-4 py-3 text-sm text-left rounded-xl hover:bg-[var(--ui-hover)] border border-[var(--ui-border)] transition-colors"
              >
                <AppIcon name="spreadsheet" size={18} className="text-[var(--ui-accent)]" />
                <div>
                  <div className="font-medium">View Data</div>
                  <div className="text-xs text-[var(--ui-text-muted)]">SELECT * FROM table LIMIT 300</div>
                </div>
              </button>
              <button
                type="button"
                onClick={handleViewTableDDL}
                className="w-full flex items-center gap-3 px-4 py-3 text-sm text-left rounded-xl hover:bg-[var(--ui-hover)] border border-[var(--ui-border)] transition-colors"
              >
                <AppIcon name="code-block" size={18} className="text-[var(--ui-success-fg)]" />
                <div>
                  <div className="font-medium">View DDL</div>
                  <div className="text-xs text-[var(--ui-text-muted)]">SHOW CREATE TABLE</div>
                </div>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* DDL Popup Modal */}
      {ddlContent && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
          <div
            className="fixed inset-0 bg-black/50 backdrop-blur-[2px]"
            onClick={() => setDdlContent(null)}
            aria-hidden="true"
          />
          <div role="dialog" aria-modal="true" className="relative w-full max-w-2xl ui-dialog rounded-2xl flex flex-col max-h-[80vh]">
            {/* Header */}
            <div className="flex items-center justify-between px-5 py-3 border-b border-[var(--ui-border)] flex-shrink-0">
              <div>
                <h3 className="text-sm font-semibold">
                  DDL — {ddlContent.tableName}
                </h3>
                <p className="text-xs text-[var(--ui-text-muted)]">CREATE TABLE statement</p>
              </div>
              <div className="flex items-center gap-2">
                <Button
                  size="sm"
                  variant="primary"
                  onClick={handleCopyDDL}
                  disabled={ddlLoading || !ddlContent.ddl}
                >
                  Copy DDL
                </Button>
                <button
                  type="button"
                  onClick={() => setDdlContent(null)}
                  className="icon-action text-[var(--ui-text-muted)]"
                  aria-label="Close"
                >
                  <AppIcon name="x" size={18} />
                </button>
              </div>
            </div>
            {/* Content */}
            <div className="flex-1 overflow-auto p-5">
              {ddlLoading ? (
                <div className="flex items-center justify-center py-8">
                  <LoadingSpinner />
                  <span className="ml-2 text-sm text-[var(--ui-text-muted)]">Loading DDL...</span>
                </div>
              ) : (
                <pre className="text-xs font-mono whitespace-pre-wrap bg-[var(--ui-surface-subtle)] p-4 rounded-xl border border-[var(--ui-border)] overflow-auto">
                  {ddlContent.ddl}
                </pre>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Dangerous Query Confirmation Modal */}
      {confirmQuery&&<ConfirmDialog confirmation={{title:'Confirm Execution',target:confirmQuery.sql,description:'This query modifies data. Execute on the active connection?',action:async()=>{await executeQuery(confirmQuery.sql);}}} onClose={handleCancelExecute}/>}
    </div>
  );
}

/** Connection-grouped tree view for Database Explorer */
interface ConnectionTreeViewProps {
  connections: ConnectionItem[];
  connectionDatabases: Record<string, string[]>;
  tables: Record<string, string[]>;
  tableEntries: Record<string, TableEntry[]>;
  selectedSchemas: Record<string, string>;
  onSelectSchema: (dbKey: string, schema: string) => void;
  tableStructure: Record<string, ColumnInfo[]>;
  accessDenied: string[];
  treeLoading: Record<string, boolean>;
  activeConnectionId: string | null;
  searchQuery: string;
  onExpandConnection: (connId: string) => void;
  onExpandDatabase: (connId: string, dbName: string) => void;
  onExpandTable: (connId: string, dbName: string, tableName: string, schemaName?: string) => void;
  onPreviewTable: (connId: string, dbName: string, tableName: string, schemaName?: string) => void;
  onSelectConnection: (connId: string) => void;
}

function ConnectionTreeView({
  connections,
  connectionDatabases,
  tables,
  tableEntries,
  selectedSchemas,
  onSelectSchema,
  tableStructure,
  accessDenied,
  treeLoading,
  activeConnectionId,
  searchQuery,
  onExpandConnection,
  onExpandDatabase,
  onExpandTable,
  onPreviewTable,
  onSelectConnection,
}: ConnectionTreeViewProps) {
  const [expandedConnections, setExpandedConnections] = useState<Set<string>>(new Set());
  const [expandedDatabases, setExpandedDatabases] = useState<Set<string>>(new Set());
  const [expandedTables, setExpandedTables] = useState<Set<string>>(new Set());

  function handleToggleConnection(connId: string) {
    setExpandedConnections((prev) => {
      const next = new Set(prev);
      if (next.has(connId)) {
        next.delete(connId);
      } else {
        next.add(connId);
        onExpandConnection(connId);
        onSelectConnection(connId);
      }
      return next;
    });
  }

  function handleToggleDatabase(connId: string, dbName: string) {
    const key = `${connId}.${dbName}`;
    setExpandedDatabases((prev) => {
      const next = new Set(prev);
      if (next.has(key)) {
        next.delete(key);
      } else {
        next.add(key);
        onExpandDatabase(connId, dbName);
      }
      return next;
    });
  }

  function handleToggleTable(connId: string, dbName: string, tableName: string, schemaName?: string) {
    const qualified = schemaName ? `${schemaName}.${tableName}` : tableName;
    const key = `${connId}.${dbName}.${qualified}`;
    setExpandedTables((prev) => {
      const next = new Set(prev);
      if (next.has(key)) {
        next.delete(key);
      } else {
        next.add(key);
        onExpandTable(connId, dbName, tableName, schemaName);
      }
      return next;
    });
  }

  const query = searchQuery.toLowerCase().trim();

  return (
    <div className="text-sm" role="tree">
      <ul className="space-y-0.5" role="group">
        {connections.map((conn) => {
          const isConnExpanded = expandedConnections.has(conn.id);
          const isConnLoading = treeLoading[conn.id] ?? false;
          const isActive = activeConnectionId === conn.id;
          const allDbs = connectionDatabases[conn.id] ?? [];
          const connLabel = conn.label || `${conn.host}:${conn.port}`;

          // Filter databases and tables by search query
          let dbs = allDbs;
          if (query) {
            dbs = allDbs.filter((dbName) => {
              // Match database name
              if (dbName.toLowerCase().includes(query)) return true;
              // Match any table in this database
              const dbKey = `${conn.id}.${dbName}`;
              const dbTables = tables[dbKey] ?? [];
              return dbTables.some((t) => t.toLowerCase().includes(query));
            });
            // If no databases match and connection label doesn't match, hide this connection
            if (dbs.length === 0 && !connLabel.toLowerCase().includes(query)) {
              return null;
            }
          }

          return (
            <li key={conn.id} role="treeitem" aria-expanded={isConnExpanded}>
              {/* Connection node */}
              <button
                type="button"
                onClick={() => handleToggleConnection(conn.id)}
                className={`w-full flex items-center gap-1.5 px-2 py-1.5 rounded-lg transition-colors text-left ${
                  isActive
                    ? 'bg-[var(--ui-accent-soft)] border border-[color-mix(in_srgb,var(--ui-accent)_35%,transparent)]'
                    : 'hover:bg-[var(--ui-hover)]'
                }`}
              >
                <span className="text-[11px] text-[var(--ui-text-muted)] w-3 flex-shrink-0">
                  {isConnExpanded ? '▼' : '▶'}
                </span>
                <AppIcon name="database" size={14} className="flex-shrink-0 text-[var(--ui-text-muted)]" />
                <span className="truncate font-medium text-xs">
                  {connLabel}
                </span>
                <Badge className="ml-auto flex-shrink-0">
                  {conn.dbType.toUpperCase()}
                </Badge>
                {isConnLoading && (
                  <span className="flex-shrink-0">
                    <LoadingSpinner />
                  </span>
                )}
              </button>

              {/* Databases list */}
              {isConnExpanded && (
                <ul className="ml-4 mt-0.5 space-y-0.5" role="group">
                  {dbs.length === 0 && !isConnLoading && (
                    <li className="px-2 py-1 text-xs text-[var(--ui-text-muted)] italic">
                      No databases found
                    </li>
                  )}
                  {dbs.map((dbName) => {
                    const dbKey = `${conn.id}.${dbName}`;
                    const isDbExpanded = expandedDatabases.has(dbKey);
                    const isDbLoading = treeLoading[dbKey] ?? false;
                    const isDbAccessDenied = accessDenied.includes(dbKey);
                    const entries = tableEntries[dbKey] ?? normalizeTableEntries(tables[dbKey] ?? []);
                    const distinctSchemas = getDistinctSchemas(entries);
                    const activeSchema = selectedSchemas[dbKey] || 'all';
                    const schemaFiltered = activeSchema === 'all'
                      ? entries
                      : entries.filter((entry) => entry.schema === activeSchema);
                    const dbTables = query
                      ? schemaFiltered.filter((t) => t.name.toLowerCase().includes(query) || (t.schema || '').toLowerCase().includes(query) || dbName.toLowerCase().includes(query))
                      : schemaFiltered;

                    return (
                      <li key={dbKey} role="treeitem" aria-expanded={isDbExpanded}>
                        {/* Database node */}
                        <button
                          type="button"
                          onClick={() => handleToggleDatabase(conn.id, dbName)}
                          disabled={isDbAccessDenied}
                          className="w-full flex items-center gap-1.5 px-2 py-1 rounded-lg hover:bg-[var(--ui-hover)] transition-colors text-left"
                        >
                          {!isDbAccessDenied && (
                            <span className="text-[11px] text-[var(--ui-text-muted)] w-3 flex-shrink-0">
                              {isDbExpanded ? '▼' : '▶'}
                            </span>
                          )}
                          {isDbAccessDenied && (
                            <AppIcon name="lock" size={12} className="flex-shrink-0 text-[var(--ui-danger-fg)]" />
                          )}
                          <AppIcon name="folder" size={13} className="flex-shrink-0 text-[var(--ui-text-muted)]" />
                          <span className={`truncate ${isDbAccessDenied ? 'text-[var(--ui-text-muted)]' : ''}`}>
                            {dbName}
                          </span>
                          {isDbAccessDenied && (
                            <span className="ml-auto text-xs text-[var(--ui-danger-fg)] flex-shrink-0">
                              Access denied
                            </span>
                          )}
                          {isDbLoading && (
                            <span className="ml-auto flex-shrink-0"><LoadingSpinner /></span>
                          )}
                        </button>

                        {/* Tables list */}
                        {isDbExpanded && !isDbAccessDenied && (
                          <ul className="ml-4 mt-0.5 space-y-0.5 overflow-x-hidden" role="group">
                            {distinctSchemas.length > 0 && (
                              <li className="px-1 pb-1">
                                <Select
                                  aria-label={`Schema filter for ${dbName}`}
                                  className="w-full ui-field-sm"
                                  value={activeSchema}
                                  onChange={(e) => onSelectSchema(dbKey, e.target.value)}
                                >
                                  <option value="all">All schemas ({distinctSchemas.length})</option>
                                  {distinctSchemas.map((schemaName) => (
                                    <option key={schemaName} value={schemaName}>{schemaName}</option>
                                  ))}
                                </Select>
                              </li>
                            )}
                            {dbTables.length === 0 && !isDbLoading && (
                              <li className="px-2 py-1 text-xs text-[var(--ui-text-muted)] italic">
                                No tables found
                              </li>
                            )}
                            {dbTables.map((entry) => {
                              const tableName = entry.name;
                              const schemaName = entry.schema;
                              const displayName = schemaName && schemaName !== 'public' ? `${schemaName}.${tableName}` : tableName;
                              const tableKey = `${conn.id}.${dbName}.${schemaName ? `${schemaName}.${tableName}` : tableName}`;
                              const isTableExpanded = expandedTables.has(tableKey);
                              const isTableLoading = treeLoading[tableKey] ?? false;
                              const columns = tableStructure[tableKey] ?? [];

                              return (
                                <li key={tableKey} role="treeitem" aria-expanded={isTableExpanded}>
                                  {/* Table node */}
                                  <button
                                    type="button"
                                    onClick={() => handleToggleTable(conn.id, dbName, tableName, schemaName)}
                                    onDoubleClick={(e) => {
                                      e.preventDefault();
                                      onPreviewTable(conn.id, dbName, tableName, schemaName);
                                    }}
                                    onContextMenu={(e) => {
                                      e.preventDefault();
                                      onPreviewTable(conn.id, dbName, tableName, schemaName);
                                    }}
                                    className="w-full flex items-center gap-1.5 px-2 py-1 rounded-lg hover:bg-[var(--ui-hover)] transition-colors text-left"
                                  >
                                    <span className="text-[11px] text-[var(--ui-text-muted)] w-3 flex-shrink-0">
                                      {isTableExpanded ? '▼' : '▶'}
                                    </span>
                                    <AppIcon name="spreadsheet" size={13} className="flex-shrink-0 text-[var(--ui-text-muted)]" />
                                    <span className="truncate">
                                      {displayName}
                                    </span>
                                    {schemaName && (
                                      <span className="ml-auto text-[11px] text-[var(--ui-text-muted)] shrink-0">
                                        {schemaName}
                                      </span>
                                    )}
                                    {isTableLoading && (
                                      <span className="ml-auto flex-shrink-0"><LoadingSpinner /></span>
                                    )}
                                  </button>

                                  {/* Columns list */}
                                  {isTableExpanded && (
                                    <ul className="ml-4 mt-0.5 space-y-0.5" role="group">
                                      {columns.length === 0 && !isTableLoading && (
                                        <li className="px-2 py-0.5 text-xs text-[var(--ui-text-muted)] italic">
                                          No columns found
                                        </li>
                                      )}
                                      {columns.map((col) => (
                                        <li
                                          key={`${tableKey}.${col.name}`}
                                          className="flex items-center gap-1.5 px-2 py-0.5 text-xs"
                                          role="treeitem"
                                        >
                                          <AppIcon name={col.primaryKey ? 'key' : 'minus-small'} size={12} className="flex-shrink-0 text-[var(--ui-text-muted)]" />
                                          <span className="font-medium">
                                            {col.name}
                                          </span>
                                          <span className="text-[var(--ui-text-muted)]">
                                            {col.type}
                                          </span>
                                          {col.nullable && (
                                            <span className="text-[var(--ui-text-muted)] text-[11px]">
                                              NULL
                                            </span>
                                          )}
                                          {!col.nullable && (
                                            <span className="text-[var(--ui-warning-fg)] text-[11px]">
                                              NOT NULL
                                            </span>
                                          )}
                                        </li>
                                      ))}
                                    </ul>
                                  )}
                                </li>
                              );
                            })}
                          </ul>
                        )}
                      </li>
                    );
                  })}
                </ul>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}

/** Reusable loading spinner */
function LoadingSpinner() {
  return (
    <svg
      className="animate-spin h-4 w-4 text-[var(--ui-text-muted)]"
      xmlns="http://www.w3.org/2000/svg"
      fill="none"
      viewBox="0 0 24 24"
      aria-hidden="true"
      data-testid="loading-spinner"
    >
      <circle
        className="opacity-25"
        cx="12"
        cy="12"
        r="10"
        stroke="currentColor"
        strokeWidth="4"
      />
      <path
        className="opacity-75"
        fill="currentColor"
        d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z"
      />
    </svg>
  );
}
