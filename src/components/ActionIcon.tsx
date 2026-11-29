import { AppIcon } from '@/components/ui';
import type { McpIconName } from '@/lib/icons/mcp-icons';

const ACTION_ICON_MAP: Record<
  'copy' | 'download' | 'clock' | 'edit' | 'trash' | 'summary' | 'window' | 'logo' | 'logout',
  McpIconName
> = {
  copy: 'copy',
  download: 'download',
  clock: 'clock',
  edit: 'edit',
  trash: 'trash',
  summary: 'file',
  window: 'sidebar',
  logo: 'library',
  logout: 'logout',
};

export default function ActionIcon({
  name,
}: {
  name: 'copy' | 'download' | 'clock' | 'edit' | 'trash' | 'summary' | 'window' | 'logo' | 'logout';
}) {
  return <AppIcon name={ACTION_ICON_MAP[name]} size={18} />;
}
