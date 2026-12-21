# OAKS Plugin Registry

Static, Git-backed plugin catalog for [**OAKS v1**](https://github.com/PeWu/oaks) visualization plugins. Each plugin lives in its own folder under `plugins/<id>/` so pull requests never collide, and GitHub Actions validates, sandbox-tests, triages, and deploys everything into `registry.json` + `assets/` on GitHub Pages.

## Live Registry URL

Point any OAKS v1 shell at the hosted registry feed:

- **Registry JSON:** https://pewu.github.io/oaks-registry/registry.json

## Repository Layout

```text
oaks-registry/
├── plugins/
│   └── <plugin-id>/
│       ├── manifest.json       # OAKS v1 PluginManifest (+ optional "curated": true)
│       ├── README.md           # Default Markdown description (embedded into `readme` at build time)
│       ├── README.<locale>.md  # Optional localized descriptions (embedded into `locales.<locale>.readme`)
│       └── assets/
│           ├── preview.png           # Light 2:1 close-up detail crop (640x320, <= 250 KB)
│           ├── preview-dark.png      # Dark 2:1 close-up detail crop (640x320, <= 250 KB)
│           ├── preview-icon.png      # Light 1:1 tight square crop (160x160, <= 250 KB)
│           ├── preview-icon-dark.png # Dark 1:1 tight square crop (160x160, <= 250 KB)
│           └── shot-1.png            # Sample screenshots (PNG/WebP/JPEG, <= 500 KB each)
├── scripts/
│   ├── build-registry.mjs      # Compiles plugins/* -> dist/registry.json + dist/assets/
│   ├── validate-registry.mjs   # Validates manifests, CORS, SHA-256, 3 MB budget, SLSA provenance & assets
│   ├── capture-previews.mjs    # Generates light/dark 2:1 & 1:1 cropped thumbnails via Playwright
│   ├── check-pr-scope.mjs      # Deterministic PR diff-scope & Tier 1 / Tier 2 classifier
│   ├── smoke-test-plugins.mjs  # Headless Playwright sandbox runtime test (boot, lifecycle, exports, egress)
│   └── ai-review-pr.mjs        # Trusted two-stage AI diff reviewer & PR triage commenter
├── docs/
│   └── future-discovery-and-ranking.md
└── .github/workflows/
    ├── validate.yml            # Untrusted PR gate: scope check, validation, provenance, Playwright smoke test
    ├── ai-review.yml           # Trusted workflow_run AI review & optional Tier 1 auto-merge
    └── deploy-pages.yml        # Builds and deploys dist/ to GitHub Pages
```

## Submitting a Plugin

> **New to building OAKS plugins?** Follow the step-by-step [OAKS Plugin Tutorial](https://github.com/PeWu/oaks/blob/main/docs/plugin-tutorial.md) for a complete walkthrough covering creation, local debugging, GitHub Pages + SLSA release automation, and submitting here.

1. Host an immutable, CORS-enabled (`Access-Control-Allow-Origin: *`) HTTPS `plugin.js` bundle with a GitHub Artifact Attestation (SLSA Build Provenance) linked to your public `repositoryUrl`.
2. Fork this repo and add `plugins/<your-plugin-id>/` containing:
   - `manifest.json` (OAKS v1 manifest pointing to your immutable `https://` `bundleUrl` and exact `sha256`, without inline `readme`)
   - `README.md` (user-facing description embedded into `manifest.readme` at build time; optionally add `README.<locale>.md`, e.g. `README.pl.md`, embedded into `manifest.locales.<locale>.readme`)
   - `assets/preview.png`, `assets/preview-dark.png` (required 2:1 close-up detail crops, recommended `640×320`, min `400×200`, <= 250 KB each, distinct light & dark captures)
   - `assets/preview-icon.png`, `assets/preview-icon-dark.png` (required 1:1 tight square crops for collapsed rails, recommended `160×160`, min `96×96`, <= 250 KB each, distinct light & dark captures)
   - `assets/shot-*.png` (optional full-view sample screenshots, <= 500 KB each)
   - **Tip:** Frame thumbnails tightly around 2–3 signature cards/elements (no large empty margins or zoom toolbars). You can auto-generate all 4 PNGs via `node scripts/capture-previews.mjs --only <your-plugin-id>`.
3. Open a pull request — CI automatically runs manifest/CORS/SHA-256 checks, SLSA provenance verification, and headless Playwright sandbox smoke tests.

## PR Automation & Trust Model

1. **Deterministic Security Gates (`validate.yml`, zero secrets):**
   - **Manifest & assets:** Schema validation, CORS headers, exact SHA-256, 3 MB bundle size budget, raster-only assets within size caps.
   - **SLSA build provenance (`--verify-attestations`):** Runs `gh attestation verify <bundle> --repo <owner/repo> --deny-self-hosted-runners` proving the bundle came from GitHub-hosted Actions in `manifest.repositoryUrl`.
   - **Anti-hijacking (`--base-ref`):** Forbids changing an existing plugin's `repositoryUrl` unless a maintainer applies the `allow-repo-transfer` label.
   - **Headless Playwright Sandbox Smoke Test (`smoke-test-plugins.mjs`):** Boots the real bundle in `@oaksjs/shell` (`<iframe sandbox="allow-scripts">` + `frame-src 'none'`), verifies non-empty render, exercises theme/locale/root switches + `null` root, verifies every declared export format (including `printIsolatedHtml`), and asserts zero unexpected egress or errors.
   - **Tier Classification (`check-pr-scope.mjs`):**
     - **Tier 1 (auto-merge eligible):** Touches exactly one existing offline (`networkAccess: []`) plugin with unchanged `repositoryUrl`, `networkAccess`, and `curated`, and no files outside `plugins/<id>/`.
     - **Tier 2 (always human review):** New plugins, `networkAccess` / `repositoryUrl` / `curated` changes, multi-plugin PRs, or changes outside `plugins/<id>/`.
2. **Trusted AI Diff Review (`ai-review.yml`, `workflow_run`):**
   - Never checks out or executes untrusted PR code; reviews the PR diff + attested source-repo commit diff (`oldSha...newSha`) as untrusted text using Gemini (`GEMINI_API_KEY` secret; falls back gracefully to deterministic summary + `needs-human-review` if unset).
   - Can only escalate a Tier 1 PR to human review — never bypass a Tier 2 escalation or failed deterministic check.
   - Auto-merge stays disabled by default until repository variable `OAKS_ENABLE_AUTO_MERGE=true` is enabled.

## Local Commands

```bash
pnpm install
pnpm format:check     # Check formatting
pnpm validate         # Validate manifests, live HTTPS bundle URLs, CORS, SHA-256 & assets
pnpm validate:ci      # Same + SLSA attestation verification (requires gh >= 2.49)
pnpm smoke-test       # Run headless Playwright sandbox smoke tests against all plugins
pnpm build            # Compile dist/registry.json + dist/assets/
```

## License

Apache-2.0
