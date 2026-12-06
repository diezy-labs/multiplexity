'use client';

import { useState, useRef, useEffect, useCallback } from 'react';
import { AppIcon, Badge, Button } from '@/components/ui';
import {
  getDisplayState,
  formatExecutionTime,
  getTruncationMessage,
  getAffectedRowsMessage,
  shouldShowExportButton,
  formatCellValue,
} from './query-results-utils';
import type { QueryResult } from './query-results-utils';

export type { QueryResult };

export interface QueryResultsProps {
  result: QueryResult | null;
  error: string | null;
  isLoading: boolean;
  onExport: () => void;
  onCopyQuery?: (sql: string) => void;
  tableName?: string;
  /** Execute an UPDATE query directly */
  onExecuteUpdate?: (sql: string) => void;
}

interface ContextMenuState {
  visible: boolean;
  x: number;
  y: number;
  rowIdx: number;
}

interface EditingCell {
  rowIdx: number;
  colIdx: number;
  value: string;
  originalValue: unknown;
}

interface PendingEdit {
  rowIdx: number;
  col: string;
  newValue: string;
  originalValue: unknown;
}

export default function QueryResults({
  result,
  error,
  isLoading,
  onExport,
  onCopyQuery,
  tableName,
  onExecuteUpdate,
}: QueryResultsProps) {
  const [selectedRowIdx, setSelectedRowIdx] = useState<number | null>(null);
  const [contextMenu, setContextMenu] = useState<ContextMenuState>({ visible: false, x: 0, y: 0, rowIdx: -1 });
  const [editingCell, setEditingCell] = useState<EditingCell | null>(null);
  const [pendingEdit, setPendingEdit] = useState<PendingEdit | null>(null);
  const [pkColumn, setPkColumn] = useState<string | null>(null);
  const [showPkPicker, setShowPkPicker] = useState(false);
  const [pendingEditForPk, setPendingEditForPk] = useState<PendingEdit | null>(null);
  const contextMenuRef = useRef<HTMLDivElement>(null);
  const editInputRef = useRef<HTMLInputElement>(null);
  const displayState = getDisplayState(result, error, isLoading);
  const showExport = shouldShowExportButton(result, isLoading);

  // Focus input when editing starts (only on initial open, not on every value change)
  const prevEditingRef = useRef<{ rowIdx: number; colIdx: number } | null>(null);
  useEffect(() => {
    if (editingCell && editInputRef.current) {
      const isNewCell = !prevEditingRef.current ||
        prevEditingRef.current.rowIdx !== editingCell.rowIdx ||
        prevEditingRef.current.colIdx !== editingCell.colIdx;
      if (isNewCell) {
        editInputRef.current.focus();
        editInputRef.current.select();
      }
      prevEditingRef.current = { rowIdx: editingCell.rowIdx, colIdx: editingCell.colIdx };
    } else {
      prevEditingRef.current = null;
    }
  }, [editingCell]);

  // Close context menu on click outside
  useEffect(() => {
    function handleClickOutside(e: MouseEvent) {
      if (contextMenuRef.current && !contextMenuRef.current.contains(e.target as Node)) {
        setContextMenu((prev) => ({ ...prev, visible: false }));
      }
    }
    if (contextMenu.visible) {
      document.addEventListener('mousedown', handleClickOutside);
      return () => document.removeEventListener('mousedown', handleClickOutside);
    }
  }, [contextMenu.visible]);

  // Close context menu on scroll
  useEffect(() => {
    function handleScroll() {
      setContextMenu((prev) => ({ ...prev, visible: false }));
    }
    document.addEventListener('scroll', handleScroll, true);
    return () => document.removeEventListener('scroll', handleScroll, true);
  }, []);

  // Global keyboard shortcut for save (Cmd+S / Ctrl+S)
  useEffect(() => {
    function handleKeyDown(e: KeyboardEvent) {
      if ((e.metaKey || e.ctrlKey) && e.key === 's' && editingCell) {
        e.preventDefault();
        commitEdit();
      }
    }
    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  });

  const handleRowClick = useCallback((rowIdx: number) => {
    if (editingCell) return; // Don't change selection while editing
    setSelectedRowIdx((prev) => (prev === rowIdx ? null : rowIdx));
  }, [editingCell]);

  const handleRowContextMenu = useCallback((e: React.MouseEvent, rowIdx: number) => {
    e.preventDefault();
    setSelectedRowIdx(rowIdx);
    setContextMenu({ visible: true, x: e.clientX, y: e.clientY, rowIdx });
  }, []);

  const handleCellDoubleClick = useCallback((rowIdx: number, colIdx: number) => {
    if (!result) return;
    const col = result.columns[colIdx];
    const val = result.rows[rowIdx][col];
    setEditingCell({
      rowIdx,
      colIdx,
      value: val === null ? '' : String(val),
      originalValue: val,
    });
    setSelectedRowIdx(rowIdx);
  }, [result]);

  const commitEdit = useCallback(() => {
    if (!editingCell || !result) return;
    const col = result.columns[editingCell.colIdx];
    const newValue = editingCell.value;
    const originalValue = editingCell.originalValue;

    // Check if value actually changed
    const originalStr = originalValue === null ? '' : String(originalValue);
    if (newValue === originalStr) {
      setEditingCell(null);
      return;
    }

    const edit: PendingEdit = {
      rowIdx: editingCell.rowIdx,
      col,
      newValue,
      originalValue,
    };

    // Check if we have a primary key column
    if (!pkColumn) {
      // Need to ask user to pick a PK column
      setPendingEditForPk(edit);
      setShowPkPicker(true);
      setEditingCell(null);
      return;
    }

    setPendingEdit(edit);
    setEditingCell(null);
  }, [editingCell, result, pkColumn]);

  const handleEditKeyDown = useCallback((e: React.KeyboardEvent) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      commitEdit();
    } else if (e.key === 'Escape') {
      setEditingCell(null);
    }
  }, [commitEdit]);

  const handleConfirmUpdate = useCallback(() => {
    if (!pendingEdit || !result || !tableName) {
      setPendingEdit(null);
      return;
    }

    const table = tableName;
    const row = result.rows[pendingEdit.rowIdx];
    const pkCol = pkColumn || result.columns[0];
    const pkVal = row[pkCol];

    const whereClause = pkVal === null
      ? `\`${pkCol}\` IS NULL`
      : typeof pkVal === 'number'
        ? `\`${pkCol}\` = ${pkVal}`
        : `\`${pkCol}\` = '${String(pkVal).replace(/'/g, "''")}'`;

    const newVal = pendingEdit.newValue === '' ? 'NULL' : `'${pendingEdit.newValue.replace(/'/g, "''")}'`;
    const sql = `UPDATE ${table} SET \`${pendingEdit.col}\` = ${newVal} WHERE ${whereClause};`;

    if (onExecuteUpdate) {
      onExecuteUpdate(sql);
    } else if (onCopyQuery) {
      onCopyQuery(sql);
    }

    setPendingEdit(null);
  }, [pendingEdit, result, tableName, pkColumn, onExecuteUpdate, onCopyQuery]);

  const handleCancelUpdate = useCallback(() => {
    setPendingEdit(null);
  }, []);

  const handleSelectPk = useCallback((col: string) => {
    setPkColumn(col);
    setShowPkPicker(false);
    // Now proceed with the pending edit
    if (pendingEditForPk) {
      setPendingEdit(pendingEditForPk);
      setPendingEditForPk(null);
    }
  }, [pendingEditForPk]);

  const handleCancelPkPicker = useCallback(() => {
    setShowPkPicker(false);
    setPendingEditForPk(null);
  }, []);

  const generateInsertQuery = useCallback((row: Record<string, unknown>) => {
    if (!result) return '';
    const table = tableName || '`table_name`';
    const cols = result.columns.map((c) => `\`${c}\``).join(', ');
    const vals = result.columns.map((col) => {
      const val = row[col];
      if (val === null) return 'NULL';
      if (typeof val === 'number') return String(val);
      return `'${String(val).replace(/'/g, "''")}'`;
    }).join(', ');
    return `INSERT INTO ${table} (${cols}) VALUES (${vals});`;
  }, [result, tableName]);

  const generateUpdateQuery = useCallback((row: Record<string, unknown>) => {
    if (!result) return '';
    const table = tableName || '`table_name`';
    const setClauses = result.columns.map((col) => {
      const val = row[col];
      if (val === null) return `\`${col}\` = NULL`;
      if (typeof val === 'number') return `\`${col}\` = ${val}`;
      return `\`${col}\` = '${String(val).replace(/'/g, "''")}'`;
    }).join(', ');
    const pkCol = pkColumn || result.columns[0];
    const pkVal = row[pkCol];
    const whereClause = pkVal === null
      ? `\`${pkCol}\` IS NULL`
      : typeof pkVal === 'number'
        ? `\`${pkCol}\` = ${pkVal}`
        : `\`${pkCol}\` = '${String(pkVal).replace(/'/g, "''")}'`;
    return `UPDATE ${table} SET ${setClauses} WHERE ${whereClause};`;
  }, [result, tableName, pkColumn]);

  const generateDeleteQuery = useCallback((row: Record<string, unknown>) => {
    if (!result) return '';
    const table = tableName || '`table_name`';
    const pkCol = pkColumn || result.columns[0];
    const pkVal = row[pkCol];
    const whereClause = pkVal === null
      ? `\`${pkCol}\` IS NULL`
      : typeof pkVal === 'number'
        ? `\`${pkCol}\` = ${pkVal}`
        : `\`${pkCol}\` = '${String(pkVal).replace(/'/g, "''")}'`;
    return `DELETE FROM ${table} WHERE ${whereClause};`;
  }, [result, tableName, pkColumn]);

  const handleCopyInsert = useCallback(() => {
    if (!result || contextMenu.rowIdx < 0) return;
    const row = result.rows[contextMenu.rowIdx];
    const sql = generateInsertQuery(row);
    if (onCopyQuery) onCopyQuery(sql); else navigator.clipboard.writeText(sql);
    setContextMenu((prev) => ({ ...prev, visible: false }));
  }, [result, contextMenu.rowIdx, generateInsertQuery, onCopyQuery]);

  const handleCopyUpdate = useCallback(() => {
    if (!result || contextMenu.rowIdx < 0) return;
    const row = result.rows[contextMenu.rowIdx];
    const sql = generateUpdateQuery(row);
    if (onCopyQuery) onCopyQuery(sql); else navigator.clipboard.writeText(sql);
    setContextMenu((prev) => ({ ...prev, visible: false }));
  }, [result, contextMenu.rowIdx, generateUpdateQuery, onCopyQuery]);

  const handleCopyDelete = useCallback(() => {
    if (!result || contextMenu.rowIdx < 0) return;
    const row = result.rows[contextMenu.rowIdx];
    const sql = generateDeleteQuery(row);
    if (onCopyQuery) onCopyQuery(sql); else navigator.clipboard.writeText(sql);
    setContextMenu((prev) => ({ ...prev, visible: false }));
  }, [result, contextMenu.rowIdx, generateDeleteQuery, onCopyQuery]);

  const handleDuplicateRow = useCallback(() => {
    if (!result || contextMenu.rowIdx < 0) return;
    const row = result.rows[contextMenu.rowIdx];
    const sql = generateInsertQuery(row);
    if (onCopyQuery) onCopyQuery(sql); else navigator.clipboard.writeText(sql);
    setContextMenu((prev) => ({ ...prev, visible: false }));
  }, [result, contextMenu.rowIdx, generateInsertQuery, onCopyQuery]);

  return (
    <div
      data-testid="query-results"
      className="flex flex-col border border-[var(--ui-border)] rounded-xl overflow-hidden h-full relative bg-[var(--ui-surface)]"
    >
      {/* Header bar */}
      <div className="flex items-center justify-between px-3 py-2 bg-[var(--ui-surface-subtle)] border-b border-[var(--ui-border)]">
        <div className="flex items-center gap-2">
          <span className="text-sm font-medium">
            Results
          </span>
          {pkColumn && (
            <Badge tone="success">
              PK: {pkColumn}
            </Badge>
          )}
        </div>
        <div className="flex items-center gap-3">
          {result && !isLoading && (
            <span data-testid="execution-time" className="text-xs text-[var(--ui-text-muted)]">
              {formatExecutionTime(result.executionTimeMs)}
            </span>
          )}
          {showExport && (
            <Button
              type="button"
              size="sm"
              onClick={onExport}
              data-testid="export-csv-btn"
              aria-label="Export CSV"
            >
              Export CSV
            </Button>
          )}
        </div>
      </div>

      {/* Truncation notification */}
      {result && result.truncated && !isLoading && (
        <div data-testid="truncation-notice" className="px-3 py-2 bg-[var(--ui-warning-soft)] border-b border-[color-mix(in_srgb,var(--ui-warning)_35%,transparent)]">
          <p className="text-xs text-[var(--ui-warning-fg)]">
            {getTruncationMessage(result.rowCount, result.totalRows)}
          </p>
        </div>
      )}

      {/* Content area */}
      <div
        role="region"
        aria-label="Query result rows"
        tabIndex={0}
        className="flex-1 min-h-[100px] overflow-auto focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--ui-ring)]"
      >
        {displayState === 'loading' && (
          <div data-testid="loading-indicator" className="flex items-center justify-center h-[150px]">
            <div className="flex items-center gap-2 text-[var(--ui-text-muted)]">
              <svg className="animate-spin h-5 w-5" xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" aria-hidden="true">
                <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
                <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z" />
              </svg>
              <span className="text-sm">Executing query...</span>
            </div>
          </div>
        )}

        {displayState === 'error' && (
          <div data-testid="error-message" className="p-4">
            <div className="p-3 bg-[var(--ui-danger-soft)] border border-[color-mix(in_srgb,var(--ui-danger)_35%,transparent)] rounded-xl">
              <p className="text-sm text-[var(--ui-danger-fg)] font-mono whitespace-pre-wrap">{error}</p>
            </div>
          </div>
        )}

        {displayState === 'initial' && (
          <div data-testid="initial-state" className="flex items-center justify-center h-[150px] text-[var(--ui-text-muted)]">
            <p className="text-sm">Run a query to see results here.</p>
          </div>
        )}

        {displayState === 'empty' && (
          <div data-testid="empty-results" className="flex items-center justify-center h-[150px] text-[var(--ui-text-muted)]">
            <p className="text-sm">No results returned.</p>
          </div>
        )}

        {displayState === 'mutation' && result && (
          <div data-testid="mutation-result" className="flex items-center justify-center h-[150px]">
            <div className="text-center">
              <AppIcon name="check-circle" size={28} className="mx-auto text-[var(--ui-success-fg)] mb-2" />
              <p className="text-sm">{getAffectedRowsMessage(result.affectedRows ?? 0)}</p>
            </div>
          </div>
        )}

        {/* SELECT results table */}
        {displayState === 'select' && result && (
          <table data-testid="results-table" className="w-full text-sm text-left">
            <thead className="sticky top-0 bg-[var(--ui-surface-subtle)] border-b border-[var(--ui-border)] z-10">
              <tr>
                {result.columns.map((col, idx) => (
                  <th
                    key={idx}
                    className={`px-3 py-2 text-xs font-semibold whitespace-nowrap cursor-pointer hover:text-[var(--ui-accent)] ${
                      pkColumn === col ? 'text-[var(--ui-success-fg)]' : 'text-[var(--ui-text-muted)]'
                    }`}
                    onClick={() => setPkColumn(col)}
                    title={pkColumn === col ? `Primary key: ${col}` : `Click to set as primary key`}
                  >
                    {pkColumn === col && <AppIcon name="key" size={12} className="inline mr-1" />}
                    {col}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--ui-border)]">
              {result.rows.map((row, rowIdx) => (
                <tr
                  key={rowIdx}
                  onClick={() => handleRowClick(rowIdx)}
                  onContextMenu={(e) => handleRowContextMenu(e, rowIdx)}
                  className={`transition-colors ${
                    selectedRowIdx === rowIdx
                      ? 'bg-[var(--ui-accent-soft)] border-l-2 border-l-[var(--ui-accent)]'
                      : 'hover:bg-[var(--ui-hover)]'
                  }`}
                >
                  {result.columns.map((col, colIdx) => (
                    <td
                      key={colIdx}
                      onDoubleClick={() => handleCellDoubleClick(rowIdx, colIdx)}
                      className={`px-3 py-1.5 text-xs whitespace-nowrap cursor-pointer ${
                        editingCell?.rowIdx === rowIdx && editingCell?.colIdx === colIdx
                          ? 'p-0'
                          : row[col] === null
                            ? 'text-[var(--ui-text-muted)] italic'
                            : ''
                      }`}
                    >
                      {editingCell?.rowIdx === rowIdx && editingCell?.colIdx === colIdx ? (
                        <input
                          ref={editInputRef}
                          type="text"
                          value={editingCell.value}
                          onChange={(e) => setEditingCell({ ...editingCell, value: e.target.value })}
                          onKeyDown={handleEditKeyDown}
                          onBlur={commitEdit}
                          className="w-full px-2 py-1 text-xs bg-[var(--ui-warning-soft)] border-2 border-[var(--ui-warning)] rounded outline-none"
                        />
                      ) : (
                        formatCellValue(row[col])
                      )}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      {/* Footer */}
      {displayState === 'select' && result && (
        <div className="px-3 py-1.5 bg-[var(--ui-surface-subtle)] border-t border-[var(--ui-border)] flex items-center justify-between">
          <span data-testid="row-count" className="text-xs text-[var(--ui-text-muted)]">
            {result.rowCount} {result.rowCount === 1 ? 'row' : 'rows'}
          </span>
          <span className="text-[11px] text-[var(--ui-text-muted)]">
            Double-click cell to edit • Right-click row for options
          </span>
        </div>
      )}

      {/* Context menu */}
      {contextMenu.visible && (
        <div
          ref={contextMenuRef}
          className="fixed z-50 bg-[var(--ui-surface-elevated)] border border-[var(--ui-border)] rounded-xl shadow-lg py-1 min-w-[180px]"
          style={{ top: contextMenu.y, left: contextMenu.x }}
          data-testid="row-context-menu"
        >
          <button type="button" onClick={handleCopyInsert} className="w-full flex items-center gap-2 px-3 py-2 text-xs hover:bg-[var(--ui-hover)] transition-colors text-left">
            <span className="text-[var(--ui-success-fg)] font-semibold">INSERT</span>
            <span className="text-[var(--ui-text-muted)]">Copy INSERT query</span>
          </button>
          <button type="button" onClick={handleCopyUpdate} className="w-full flex items-center gap-2 px-3 py-2 text-xs hover:bg-[var(--ui-hover)] transition-colors text-left">
            <span className="text-[var(--ui-accent)] font-semibold">UPDATE</span>
            <span className="text-[var(--ui-text-muted)]">Copy UPDATE query</span>
          </button>
          <button type="button" onClick={handleCopyDelete} className="w-full flex items-center gap-2 px-3 py-2 text-xs hover:bg-[var(--ui-hover)] transition-colors text-left">
            <span className="text-[var(--ui-danger-fg)] font-semibold">DELETE</span>
            <span className="text-[var(--ui-text-muted)]">Copy DELETE query</span>
          </button>
          <div className="border-t border-[var(--ui-border)] my-1" />
          <button type="button" onClick={handleDuplicateRow} className="w-full flex items-center gap-2 px-3 py-2 text-xs hover:bg-[var(--ui-hover)] transition-colors text-left">
            <AppIcon name="clipboard" size={13} />
            <span>Duplicate row (INSERT)</span>
          </button>
        </div>
      )}

      {/* Confirm Update Modal */}
      {pendingEdit && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
          <div className="fixed inset-0 bg-black/50 backdrop-blur-[2px]" onClick={handleCancelUpdate} aria-hidden="true" />
          <div role="dialog" aria-modal="true" className="relative w-full max-w-md ui-dialog rounded-2xl p-5">
            <div className="flex items-center gap-3 mb-3">
              <div className="flex-shrink-0 w-9 h-9 flex items-center justify-center rounded-full bg-[var(--ui-warning-soft)] text-[var(--ui-warning-fg)]">
                <AppIcon name="warning" size={16} />
              </div>
              <h3 className="text-base font-semibold">Confirm Update</h3>
            </div>
            <div className="mb-3 text-sm text-[var(--ui-text-muted)]">
              <p>Are you sure you want to update column <strong className="text-[var(--ui-warning-fg)]">{pendingEdit.col}</strong>?</p>
              <div className="mt-2 p-2 bg-[var(--ui-surface-subtle)] rounded-lg text-xs font-mono">
                <div><span className="text-[var(--ui-text-muted)]">From:</span> <span className="text-[var(--ui-danger-fg)]">{pendingEdit.originalValue === null ? 'NULL' : String(pendingEdit.originalValue)}</span></div>
                <div><span className="text-[var(--ui-text-muted)]">To:</span> <span className="text-[var(--ui-success-fg)]">{pendingEdit.newValue || 'NULL'}</span></div>
              </div>
            </div>
            <div className="flex items-center justify-end gap-2">
              <Button type="button" size="sm" onClick={handleCancelUpdate}>
                Cancel
              </Button>
              <Button type="button" size="sm" variant="primary" onClick={handleConfirmUpdate}>
                Update
              </Button>
            </div>
          </div>
        </div>
      )}

      {/* Primary Key Picker Modal */}
      {showPkPicker && result && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
          <div className="fixed inset-0 bg-black/50 backdrop-blur-[2px]" onClick={handleCancelPkPicker} aria-hidden="true" />
          <div role="dialog" aria-modal="true" className="relative w-full max-w-sm ui-dialog rounded-2xl p-5">
            <h3 className="text-base font-semibold mb-2">Select Primary Key</h3>
            <p className="text-xs text-[var(--ui-text-muted)] mb-3">
              Select the WHERE key column for UPDATE queries (usually primary ID).
            </p>
            <div className="max-h-[200px] overflow-y-auto space-y-1">
              {result.columns.map((col) => (
                <button
                  key={col}
                  type="button"
                  onClick={() => handleSelectPk(col)}
                  className="w-full flex items-center gap-2 px-3 py-2 text-xs text-left rounded-lg hover:bg-[var(--ui-hover)] transition-colors"
                >
                  <AppIcon name="key" size={12} />
                  <span className="font-medium">{col}</span>
                </button>
              ))}
            </div>
            <div className="mt-3 flex justify-end">
              <Button type="button" size="sm" onClick={handleCancelPkPicker}>
                Cancel
              </Button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
