'use client';

import { useState, useEffect, useCallback } from 'react';
import { AppIcon, Skeleton } from '@/components/ui';
import type { VMResources } from '@/lib/services/resource-monitor';

interface VMResourceBarProps {
  vmId: string;
  isOnline: boolean;
  compact?: boolean;
}

function formatBytes(bytes: number): string {
  if (!bytes || bytes <= 0) return '0 B';
  const k = 1024;
  const sizes = ['B', 'KB', 'MB', 'GB', 'TB'];
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  return `${(bytes / Math.pow(k, i)).toFixed(1)} ${sizes[i]}`;
}

function getProgressColor(percent: number): string {
  if (percent >= 85) return 'bg-red-500';
  if (percent >= 70) return 'bg-yellow-500';
  return 'bg-emerald-500';
}

export default function VMResourceBar({ vmId, isOnline, compact = false }: VMResourceBarProps) {
  const [resources, setResources] = useState<VMResources | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(false);

  const fetchResources = useCallback(async () => {
    if (!isOnline) return;
    setLoading(true);
    setError(false);
    try {
      const res = await fetch(`/api/vms/${vmId}/resources`);
      if (!res.ok) throw new Error();
      const data: VMResources = await res.json();
      setResources(data);
    } catch {
      setError(true);
    } finally {
      setLoading(false);
    }
  }, [vmId, isOnline]);

  useEffect(() => {
    fetchResources();
  }, [fetchResources]);

  if (!isOnline) {
    return (
      <div className="text-xs text-[var(--ui-text-muted)] italic py-1">
        VM offline — resources unavailable
      </div>
    );
  }

  if (loading && !resources) {
    return (
      <div className="py-2 space-y-1.5">
        <Skeleton variant="line" className="w-2/3" label="Memuat data CPU/RAM/Disk..." />
      </div>
    );
  }

  if (error && !resources) {
    return (
      <div className="flex items-center justify-between py-1 text-xs text-[var(--ui-text-muted)]">
        <span>Failed to load resources</span>
        <button
          onClick={fetchResources}
          className="text-[var(--custom-focus,var(--ui-ring))] hover:underline"
        >
          Retry
        </button>
      </div>
    );
  }

  if (!resources) return null;

  if (compact) {
    return (
      <div className="flex items-center gap-3 text-xs text-[var(--ui-text-secondary,var(--ui-text-muted))] font-mono">
        <span title={`CPU Usage: ${resources.cpuPercent}%`}>
          CPU: <strong className="text-[var(--ui-text)]">{resources.cpuPercent}%</strong>
        </span>
        <span title={`RAM: ${formatBytes(resources.ram.usedBytes)} / ${formatBytes(resources.ram.totalBytes)}`}>
          RAM: <strong className="text-[var(--ui-text)]">{resources.ram.percent}%</strong>
        </span>
        <span title={`Disk: ${formatBytes(resources.disk.usedBytes)} / ${formatBytes(resources.disk.totalBytes)}`}>
          Disk: <strong className="text-[var(--ui-text)]">{resources.disk.percent}%</strong>
        </span>
      </div>
    );
  }

  return (
    <div className="mt-2 pt-2.5 border-t border-[var(--ui-border)] text-xs space-y-2">
      <div className="flex items-center justify-between text-[var(--ui-text-muted)]">
        <span className="inline-flex items-center gap-1.5 truncate max-w-[200px]" title={resources.uptime}>
          <AppIcon name="clock" size={12} />
          <span className="truncate">{resources.uptime}</span>
        </span>
        <button
          onClick={fetchResources}
          disabled={loading}
          className="icon-action !w-6 !h-6 text-[var(--ui-text-muted)]"
          title="Refresh resources"
          aria-label="Refresh resources"
        >
          <AppIcon name="reload" size={13} className={loading ? 'animate-spin' : ''} />
        </button>
      </div>

      {/* CPU */}
      <div>
        <div className="flex justify-between text-xs mb-1">
          <span className="text-[var(--ui-text-muted)]">CPU</span>
          <span className="font-mono font-medium text-[var(--ui-text)]">
            {resources.cpuPercent}%
          </span>
        </div>
        <div className="w-full bg-[var(--ui-surface-subtle,var(--ui-hover))] h-1.5 rounded-full overflow-hidden">
          <div
            className={`h-full w-full origin-left transition-[transform,background-color] duration-300 ${getProgressColor(resources.cpuPercent)}`}
            style={{ transform: `scaleX(${Math.min(100, Math.max(0, resources.cpuPercent)) / 100})` }}
          />
        </div>
      </div>

      {/* RAM */}
      <div>
        <div className="flex justify-between text-xs mb-1">
          <span className="text-[var(--ui-text-muted)]">RAM</span>
          <span className="font-mono font-medium text-[var(--ui-text)]">
            {formatBytes(resources.ram.usedBytes)} / {formatBytes(resources.ram.totalBytes)} ({resources.ram.percent}%)
          </span>
        </div>
        <div className="w-full bg-[var(--ui-surface-subtle,var(--ui-hover))] h-1.5 rounded-full overflow-hidden">
          <div
            className={`h-full w-full origin-left transition-[transform,background-color] duration-300 ${getProgressColor(resources.ram.percent)}`}
            style={{ transform: `scaleX(${Math.min(100, Math.max(0, resources.ram.percent)) / 100})` }}
          />
        </div>
      </div>

      {/* Disk */}
      <div>
        <div className="flex justify-between text-xs mb-1">
          <span className="text-[var(--ui-text-muted)]">Disk ({resources.disk.mount})</span>
          <span className="font-mono font-medium text-[var(--ui-text)]">
            {formatBytes(resources.disk.freeBytes)} free ({resources.disk.percent}%)
          </span>
        </div>
        <div className="w-full bg-[var(--ui-surface-subtle,var(--ui-hover))] h-1.5 rounded-full overflow-hidden">
          <div
            className={`h-full w-full origin-left transition-[transform,background-color] duration-300 ${getProgressColor(resources.disk.percent)}`}
            style={{ transform: `scaleX(${Math.min(100, Math.max(0, resources.disk.percent)) / 100})` }}
          />
        </div>
      </div>
    </div>
  );
}
