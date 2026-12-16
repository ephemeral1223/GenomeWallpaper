# Offline fonts (task 05)

The wallpaper ships its typography **offline**; no network is used at runtime and
no CDN is referenced. The binaries in this directory are the shipped assets:

| File | Family | Weight | Source |
|---|---|---|---|
| `Rajdhani-Medium.woff2` | Rajdhani (Indian Type Foundry, OFL) | 500 | `@fontsource/rajdhani@5.3.0` |
| `Rajdhani-SemiBold.woff2` | Rajdhani | 600 | same |
| `Rajdhani-Bold.woff2` | Rajdhani | 700 | same |
| `IBMPlexMono-Regular.woff2` | IBM Plex Mono (IBM, OFL) | 400 | `@fontsource/ibm-plex-mono@5.3.0` |
| `IBMPlexMono-Medium.woff2` | IBM Plex Mono | 500 | same |
| `IBMPlexMono-SemiBold.woff2` | IBM Plex Mono | 600 | same |
| `NotoSansSC-Regular.woff2` | Noto Sans SC (Google, OFL) | 400 | `@fontsource/noto-sans-sc@5.3.0` (chinese-simplified subset) |
| `NotoSansSC-Medium.woff2` | Noto Sans SC | 500 | same |
| `NotoSansSC-Regular-latin.woff2` | Noto Sans SC | 400 | same (latin subset) |
| `NotoSansSC-Medium-latin.woff2` | Noto Sans SC | 500 | same (latin subset) |

Licences ship beside the binaries as `LICENSE-*-OFL.txt` (SIL Open Font License
1.1); they must stay in the Wallpaper Engine project and in the portable ZIP.

## Why the Noto pair is split

The `chinese-simplified` subset contains Han glyphs but **not** Latin ones. The
two `-latin` faces are declared *after* the CJK faces in
`src/theme/theme.css` with an explicit `unicode-range`, so ASCII text keeps
Noto's metrics while Han text comes from the large subset. (`@font-face` rules
declared later win where `unicode-range` overlaps.)

## Regenerating

```
pnpm add -D @fontsource/rajdhani@5 @fontsource/ibm-plex-mono@5 @fontsource/noto-sans-sc@5
# then copy node_modules/@fontsource/<pkg>/files/*.woff2 here under the names above
pnpm test:web   # src/theme/fonts.test.ts fails if a binary is missing/empty/not WOFF2
```

`apps/web/src/theme/fonts.test.ts` is the gate: it checks every entry of
`fontAssets` (`src/theme/tokens.ts`) for existence, WOFF2 magic bytes, a
sensible size, a matching `@font-face` URL in `theme.css`, and the presence of
the OFL licence files. A "fonts are bundled" claim that is not backed by real
binaries therefore cannot pass CI.
