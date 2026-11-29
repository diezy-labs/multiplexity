import type { Appearance } from '@/lib/appearance';

function palette(
  id: string,
  name: string,
  background: string,
  foreground: string,
  accent: string,
  panel: string,
  theme: Appearance['theme'] = 'dark',
  options?: {
    border?: string;
    input?: string;
    buttonForeground?: string;
    focus?: string;
  },
) {
  const border = options?.border ?? `${accent}66`;
  const input = options?.input ?? background;
  const buttonForeground = options?.buttonForeground ?? (theme === 'light' ? '#faf9f5' : '#101018');
  const focus = options?.focus ?? accent;

  return {
    id,
    name,
    theme,
    colors: {
      'editor.background': background,
      'editor.foreground': foreground,
      'sideBar.background': panel,
      'sideBar.foreground': foreground,
      'panel.background': panel,
      'panel.border': border,
      'input.background': input,
      'input.foreground': foreground,
      'button.background': accent,
      'button.foreground': buttonForeground,
      'terminal.background': background,
      'terminal.foreground': foreground,
      'terminalCursor.foreground': accent,
      focusBorder: focus,
    },
  };
}

// Original UI palettes + warm paper/charcoal presets aligned with Color.svg tokens.
export const additionalThemes = [
  palette('vampire', 'Vampire', '#19131f', '#eee6f4', '#e979aa', '#261b30'),
  palette('neon', 'Neon', '#101221', '#e1f8f5', '#37efc8', '#191b32'),
  palette('nord-inspired', 'Nord inspired', '#293340', '#e0e7ef', '#91c8d4', '#333e4e'),
  palette('monokai-inspired', 'Monokai inspired', '#25271f', '#eeeede', '#b2d95f', '#303329'),
  palette('solarized-inspired', 'Solarized inspired', '#092a34', '#b3cac9', '#e7bd55', '#103743'),
  palette('paper-warm', 'Paper Warm', '#faf9f5', '#141413', '#c6613f', '#f5f4ed', 'light', {
    border: '#dedcd1',
    input: '#ffffff',
    buttonForeground: '#faf9f5',
    focus: '#4682d5',
  }),
  palette('charcoal-warm', 'Charcoal Warm', '#141413', '#faf9f5', '#d97757', '#262624', 'dark', {
    border: '#3d3d3a',
    input: '#30302e',
    buttonForeground: '#141413',
    focus: '#4682d5',
  }),
  palette('slate-classic', 'Slate Classic Dark', '#0b0f17', '#e5e7eb', '#2563eb', '#182132', 'dark', {
    border: '#374151',
    input: '#1f2937',
    buttonForeground: '#ffffff',
    focus: '#60a5fa',
  }),
  palette('slate-light', 'Slate Classic Light', '#f8fafc', '#172033', '#2563eb', '#f1f5f9', 'light', {
    border: '#d7dce5',
    input: '#ffffff',
    buttonForeground: '#ffffff',
    focus: '#4682d5',
  }),
];
