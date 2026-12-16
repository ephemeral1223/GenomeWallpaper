/**
 * Theme design tokens (task 05). Colors, fonts and scale constants are a single
 * source of truth; components import from here rather than hard-coding hex.
 * Per `docs/visual-spec.md` §2: `uiScale` affects only text/icons, never the
 * full-screen `s`, anchors or molecule.
 */
export const palette = {
  'background.base': '#000810',
  'background.field': '#001010',
  'background.panel': '#081018',
  'background.header': '#103038',
  'line.dim': '#224C59',
  'line.mid': '#3D788E',
  'text.muted': '#548DA3',
  'text.normal': '#85C7DD',
  'text.strong': '#BDEFFF',
  'cyan.core': '#70D0F0',
  'cyan.secondary': '#60C0E0',
  'cyan.faint': '#2E829F',
} as const;

export type Palette = keyof typeof palette;

export interface FontStack {
  display: string; // Rajdhani — English brand / panel titles
  mono: string; // IBM Plex Mono — numbers, coordinates, sequence
  body: string; // Noto Sans SC — Chinese + body
}

export const fonts: FontStack = {
  display: 'Rajdhani, "Noto Sans SC", sans-serif',
  mono: '"IBM Plex Mono", "Noto Sans SC", monospace',
  body: '"Noto Sans SC", "IBM Plex Mono", sans-serif',
};

/** Font asset files shipped offline with the wallpaper package. */
export const fontAssets = [
  { family: 'Rajdhani', style: 'normal', weight: 500, file: 'Rajdhani-Medium' },
  { family: 'Rajdhani', style: 'normal', weight: 600, file: 'Rajdhani-SemiBold' },
  { family: 'Rajdhani', style: 'normal', weight: 700, file: 'Rajdhani-Bold' },
  { family: 'IBM Plex Mono', style: 'normal', weight: 400, file: 'IBMPlexMono-Regular' },
  { family: 'IBM Plex Mono', style: 'normal', weight: 500, file: 'IBMPlexMono-Medium' },
  { family: 'IBM Plex Mono', style: 'normal', weight: 600, file: 'IBMPlexMono-SemiBold' },
  { family: 'Noto Sans SC', style: 'normal', weight: 400, file: 'NotoSansSC-Regular' },
  { family: 'Noto Sans SC', style: 'normal', weight: 500, file: 'NotoSansSC-Medium' },
];
