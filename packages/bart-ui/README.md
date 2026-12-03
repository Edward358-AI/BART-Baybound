# @tidebound/bart-ui

Platform-neutral Tidebound brand tokens, signage copy, and logo SVG assets shared across `apps/web` and the future `apps/mobile` Expo client. Built strictly to [`docs/DESIGN.md`](../../docs/DESIGN.md).

## Exports

- `@tidebound/bart-ui`: TypeScript design tokens (`DARK_TOKENS`, `LIGHT_TOKENS`, `DARK_LINE_COLORS`, `LIGHT_LINE_COLORS`, `getLineColor`, `getLineCssColor`, `BASEMAP_DARK`, `BASEMAP_LIGHT`, `SPACE`, `RADII`, `MOTION`, `TYPE_SCALE`), canonical copy (`DISCLAIMER_TEXT`, `HOME_COPY`, `formatSyncBreakReason`, `STORAGE_KEYS`), and SVG geometry descriptors (`MARK_GEOMETRY`).
- `@tidebound/bart-ui/tokens.css`: CSS custom properties for `:root, [data-theme="dark"]` and `[data-theme="light"]` (including light-calibrated `--line-*` palette variables), focus-visible rings, and reduced-motion token overrides.
- `@tidebound/bart-ui/assets/{mark,mark-mono,app-icon}.svg`: Optimized SVGs derived from [`docs/design/`](../../docs/design/).

## Logo & color rules

- Brand blue (`#0099CC`) and yellow (`#FFFF33`) belong **only inside the mark** (`mark.svg` and `app-icon.svg`).
- Never render transparent `mark.svg` on a light background; use `app-icon.svg` or `mark-mono.svg` in `--text-1`.
- Sync signals use `--signal-attention` (`#B4A1FF` dark / `#6E56CF` light) with `▲` and `--signal-critical` (`#FF6BB5` dark / `#C2185B` light) with `■` so they never collide with BART's Red or Yellow lines.
