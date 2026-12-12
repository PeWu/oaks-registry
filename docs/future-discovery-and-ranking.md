# Future Ideas: Plugin Discovery, Popularity & Ratings

> **Status:** Deferred for a later stage. For v1, `oaks-registry` intentionally stays simple and static (`curated` + alphabetical order, zero external metrics APIs, zero daily cron jobs).

This document captures design options for ranking, filtering, and signaling plugin popularity and quality once the OAKS plugin ecosystem grows.

---

## 1. Objective Discovery & Quality Signals (Zero Backend, Highest ROI)

Before adding popularity counters, structured metadata gives genealogy users the most practical way to find visualizations:

- **Categories / Tags:** Classify plugins in `manifest.json` (or registry metadata) by visualization type, e.g. `tree`, `fan-chart`, `biography`, `timeline`, `map`, `statistics`.
- **Recency:** Sort or filter by `releaseDate` ("Recently updated").
- **Automated Trust & Capability Badges** (computed deterministically by `build-registry.mjs` / CI):
  - `Offline` (`networkAccess: []`)
  - `Provenance Verified` (SLSA build provenance via `gh attestation verify --deny-self-hosted-runners`)
  - `Curated` (maintainer-reviewed)
  - Supported export formats (`SVG`, `PNG`, `PDF`, `Print`) and supported data formats (`simple`, `hub`, `gedcom`, `wikitree`).

---

## 2. Privacy-Preserving Popularity Metrics (Static Build-Time Fetch)

If we later add a popularity signal without running a backend server or adding client-side analytics to shells:

### Option A: jsDelivr Monthly Bundle Loads _(Recommended over GitHub Stars)_

- **Why:** Most genealogy users do not have GitHub accounts, so GitHub stars skew heavily toward developers. Monthly bundle loads reflect real end-user usage across all OAKS shells.
- **How:** For plugins hosted on jsDelivr (`cdn.jsdelivr.net/gh/<owner>/<repo>@...` or `cdn.jsdelivr.net/npm/<pkg>@...`), fetch monthly hits in GitHub Actions via jsDelivr's free public stats API (`https://data.jsdelivr.com/v1/stats/packages/gh/<owner>/<repo>` or `/npm/<pkg>`).
- **Trade-offs:** Only covers plugins hosted on jsDelivr; browser caching undercounts repeat loads, though relative ranking remains useful.

### Option B: GitHub Repository Stars

- **How:** Fetch `GET https://api.github.com/repos/{owner}/{repo}` inside a scheduled daily `deploy-pages.yml` workflow (never in the browser, which hits 60 req/hr IP limits and leaks user IPs).
- **Implementation notes to remember:**
  - Always pass `GITHUB_TOKEN: ${{ secrets.GITHUB_TOKEN }}` in `env:` (1,000 req/hr free; switch to batched GraphQL if scaling past ~200 repos).
  - Deduplicate API calls by `owner/repo`.
  - Fetch the previously deployed `https://<registry-host>/registry.json` as a **fallback cache** so transient GitHub 5xx errors preserve yesterday's star count instead of dropping to `0`.
  - Never commit daily bot updates back to `main` — inject counts at deploy time into `dist/registry.json`.
- **Caveats:** Plugins sharing a monorepo share the same star count; non-GitHub repos (GitLab, Codeberg) have no stars and should omit the field so shells hide the badge.

### Option C: npm Monthly Downloads

- Free public API (`https://api.npmjs.org/downloads/point/last-month/<pkg>`) for plugins published as npm packages.

---

## 3. Serverless / Community Ratings (Requires Extra Infrastructure)

### Option D: Anonymous Edge Load Counts (Cloudflare Pages / R2)

- If `oaks-registry` ever mirrors verified `plugin.js` bundles on Cloudflare R2/Pages, edge request metrics provide cross-host load counts with zero client-side tracking scripts.

### Option E: Community Upvotes & Reviews

- **GitHub Discussions / Reactions:** Free, spam-resistant, good for user feedback and feature requests, though requires a GitHub account.
- **Lightweight Voting Endpoint (e.g., Cloudflare Worker + KV/D1):** Works for non-GitHub users, but requires abuse/bot mitigation and ongoing maintenance.
