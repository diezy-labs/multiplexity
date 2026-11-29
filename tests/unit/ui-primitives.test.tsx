// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { Badge, Button, Card, EmptyState, InlineCarousel, PanelTabs } from '@/components/ui';

function TabsHarness() {
  const [tab, setTab] = useState<'a' | 'b' | 'c'>('a');
  return (
    <PanelTabs
      ariaLabel="Demo tabs"
      value={tab}
      onChange={setTab}
      tabs={[
        { id: 'a', label: 'Tab A' },
        { id: 'b', label: 'Tab B', disabled: true },
        { id: 'c', label: 'Tab C' },
      ]}
    />
  );
}

describe('Reusable UI primitives', () => {
  it('renders Button variants and handles clicks', () => {
    let clicks = 0;
    render(<Button variant="primary" size="sm" onClick={() => { clicks += 1; }}>Simpan</Button>);
    const btn = screen.getByRole('button', { name: 'Simpan' });
    expect(btn.className).toContain('ui-button-primary');
    expect(btn.className).toContain('ui-button-sm');
    fireEvent.click(btn);
    expect(clicks).toBe(1);
  });

  it('renders Badge semantic tones with optional dot indicator', () => {
    render(<Badge dot tone="success">Sukses</Badge>);
    const badge = screen.getByText('Sukses').closest('.ui-badge');
    expect(badge?.getAttribute('data-tone')).toBe('success');
    expect(badge?.querySelector('.ui-badge-dot')).not.toBeNull();
  });

  it('renders Card, EmptyState, and InlineCarousel semantics', () => {
    render(
      <InlineCarousel ariaLabel="Cards">
        <Card tone="elevated">
          <EmptyState title="Kosong" description="Deskripsi" />
        </Card>
      </InlineCarousel>,
    );
    expect(screen.getByRole('region', { name: 'Cards' }).className).toContain('inline-carousel');
    expect(screen.getByRole('article').className).toContain('ui-card-elevated');
    expect(screen.getByText('Kosong')).toBeTruthy();
  });

  it('supports keyboard navigation across enabled PanelTabs and skips disabled tabs', () => {
    render(<TabsHarness />);
    const tabA = screen.getByRole('tab', { name: 'Tab A' });
    const tabC = screen.getByRole('tab', { name: 'Tab C' });
    tabA.focus();
    fireEvent.keyDown(tabA, { key: 'ArrowRight' });
    expect(tabC.getAttribute('aria-selected')).toBe('true');
    fireEvent.keyDown(tabC, { key: 'Home' });
    expect(tabA.getAttribute('aria-selected')).toBe('true');
  });
});
