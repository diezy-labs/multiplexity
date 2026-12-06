// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import OpsPreviewDialog from '@/components/OpsPreviewDialog';

afterEach(cleanup);

// Same env names as PROD_RULE_TABLE in rust/app/src/pilot/policies.rs; the API classifies, the dialog renders it.
describe('OpsPreviewDialog renders the API prod classification', () => {
  it.each(['prd', 'live', 'prod-1', 'preprod', 'prodeu', 'prodcluster', 'euprod'])('blocks %s when the API says isProd', (environment) => {
    render(
      <OpsPreviewDialog
        title="t"
        preview={{ opType: 'vm_service', clusterId: '', clusterLabel: '', namespace: '', kind: '', target: 'app', environment, isProd: true, policyAllowed: true, impact: 'x' }}
        onConfirm={vi.fn()}
        onClose={vi.fn()}
      />,
    );
    expect(screen.getByText('Policy: Blocked (prod)')).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Confirm & Execute' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('allows nonprod when the API says so, whatever the name looks like', () => {
    render(
      <OpsPreviewDialog
        title="t"
        preview={{ opType: 'vm_service', clusterId: '', clusterLabel: '', namespace: '', kind: '', target: 'app', environment: 'nonprod', isProd: false, policyAllowed: true, impact: 'x' }}
        onConfirm={vi.fn()}
        onClose={vi.fn()}
      />,
    );
    expect(screen.getByText('Policy: Allowed')).toBeTruthy();
  });
});
