# App icon sources

| File | Used for |
|---|---|
| `aeres-core.svg` | Master artwork: Windows, Linux, Android, iOS and all sizes 64 px and up |
| `aeres-core-mac.svg` | `icon.icns` only: Apple's macOS grid (824 px shape in a 1024 canvas) with a soft shadow |
| `aeres-core-small.svg` | 16–48 px: no blur, no graph, thicker edges, so it stays sharp in the title bar and taskbar |

## Regenerating

Run from `apps/desktop-client`:

```
npx tauri icon src-tauri/icons/source/aeres-core.svg -o src-tauri/icons
npx tauri icon src-tauri/icons/source/aeres-core-mac.svg -o <temp-folder>
npx tauri icon src-tauri/icons/source/aeres-core-small.svg -o <temp-folder-2> --png 16,24,30,32,44,48
```

Then copy the results over the master set:
- `<temp-folder>/icon.icns` → `icon.icns`
- `<temp-folder-2>/32x32.png` → `32x32.png`
- `<temp-folder-2>/30x30.png` → `Square30x30Logo.png`
- `<temp-folder-2>/44x44.png` → `Square44x44Logo.png`

Finally, rebuild `icon.ico` from the small PNGs (16, 24, 32, 48) plus the master's 64 and 256 px images.

**Put the 48 px image first in `icon.ico`.** On Windows, Tauri uses only the first image of
`icon.ico` as the window icon, and the taskbar scales it. A 16 px image first makes the taskbar
icon blurry; the crisp 48 px one is scaled down cleanly.
