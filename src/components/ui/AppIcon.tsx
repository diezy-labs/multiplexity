import type { SVGProps } from 'react';
import { MCP_ICONS, type McpIconName } from '@/lib/icons/mcp-icons';

export interface AppIconProps extends Omit<SVGProps<SVGSVGElement>, 'children'> {
  name: McpIconName;
  size?: number;
  /** Accessible name when informative; omit to render as decorative aria-hidden SVG. */
  label?: string;
}

/** Crisp 20x20 currentColor vector icon backed by normalized SVG path data. */
export function AppIcon({ name, size = 18, label, className = '', ...rest }: AppIconProps) {
  const entry = MCP_ICONS[name];
  const informative = Boolean(label);

  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 20 20"
      width={size}
      height={size}
      fill="currentColor"
      className={`shrink-0 inline-block ${className}`.trim()}
      role={informative ? 'img' : undefined}
      aria-label={informative ? label : undefined}
      aria-hidden={informative ? undefined : true}
      focusable="false"
      {...rest}
    >
      {informative && <title>{label}</title>}
      {entry.paths.map((item, idx) => (
        <path key={idx} d={item.d} fillRule={'fillRule' in item ? item.fillRule : undefined} />
      ))}
    </svg>
  );
}
