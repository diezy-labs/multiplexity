'use client';
import { useRef, type KeyboardEvent, type ReactNode, type Ref } from 'react';

export interface PanelTabItem<T extends string = string> {
  id: T;
  label: string;
  disabled?: boolean;
  badge?: ReactNode;
}

export interface PanelTabsProps<T extends string = string> {
  tabs: readonly PanelTabItem<T>[];
  value: T;
  onChange: (value: T) => void;
  ariaLabel: string;
  className?: string;
  size?: 'sm' | 'md';
  containerRef?: Ref<HTMLDivElement>;
  idPrefix?: string;
}

/** Single-row accessible tablist with roving Arrow/Home/End keyboard navigation. */
export function PanelTabs<T extends string = string>({
  tabs,
  value,
  onChange,
  ariaLabel,
  className = '',
  size = 'md',
  containerRef,
  idPrefix,
}: PanelTabsProps<T>) {
  const refs = useRef<(HTMLButtonElement | null)[]>([]);

  function moveFocus(nextIndex: number) {
    const enabledIndices = tabs
      .map((item, idx) => (item.disabled ? -1 : idx))
      .filter((idx) => idx >= 0);
    if (!enabledIndices.length) return;
    const clamped = ((nextIndex % enabledIndices.length) + enabledIndices.length) % enabledIndices.length;
    const targetIdx = enabledIndices[clamped];
    const targetTab = tabs[targetIdx];
    const el = refs.current[targetIdx];
    el?.focus();
    el?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
    if (targetTab) onChange(targetTab.id);
  }

  function handleKeyDown(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    const enabled = tabs.map((item, idx) => ({ item, idx })).filter(({ item }) => !item.disabled);
    const pos = enabled.findIndex((entry) => entry.idx === index);
    if (pos < 0) return;

    if (event.key === 'ArrowRight') {
      event.preventDefault();
      moveFocus(pos + 1);
    } else if (event.key === 'ArrowLeft') {
      event.preventDefault();
      moveFocus(pos - 1);
    } else if (event.key === 'Home') {
      event.preventDefault();
      moveFocus(0);
    } else if (event.key === 'End') {
      event.preventDefault();
      moveFocus(enabled.length - 1);
    }
  }

  return (
    <div ref={containerRef} role="tablist" aria-label={ariaLabel} className={`panel-tabs ${className}`.trim()}>
      {tabs.map((item, idx) => {
        const selected = item.id === value;
        return (
          <button
            key={item.id}
            id={idPrefix ? `${idPrefix}-${item.id}` : undefined}
            ref={(node) => { refs.current[idx] = node; }}
            type="button"
            role="tab"
            data-tab={item.id}
            aria-selected={selected}
            aria-controls={idPrefix ? `${idPrefix}-${item.id}-panel` : undefined}
            tabIndex={selected ? 0 : -1}
            disabled={item.disabled}
            onClick={() => onChange(item.id)}
            onKeyDown={(e) => handleKeyDown(e, idx)}
            className={`panel-tab ${size === 'sm' ? 'text-xs' : 'text-sm'}`}
          >
            <span>{item.label}</span>
            {item.badge}
          </button>
        );
      })}
    </div>
  );
}

export default PanelTabs;
