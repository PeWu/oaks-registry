## Plugin Submission / Update Checklist

- [ ] `manifest.json` points to an immutable HTTPS `bundleUrl` with matching `sha256` and SLSA build provenance from `repositoryUrl`
- [ ] `README.md` (and any `README.<locale>.md`) updated without inline `readme` in `manifest.json`
- [ ] **Thumbnails (required & CI-checked):**
  - [ ] `assets/preview.png` & `assets/preview-dark.png` — distinct light & dark **2:1 close-up detail crops** (recommended `640×320`, min `400×200`, ≤ 250 KB)
  - [ ] `assets/preview-icon.png` & `assets/preview-icon-dark.png` — distinct light & dark **1:1 tight square crops** recognizable at `40×40px` (recommended `160×160`, min `96×96`, ≤ 250 KB)
  - [ ] Crops focus tightly on 2–3 signature elements without large empty margins or floating zoom toolbars (`node scripts/capture-previews.mjs --only <plugin-id>`)
- [ ] `pnpm format:check && pnpm validate && pnpm build` pass locally
