Contextual Family Trees (CFT) ported from **[jlmborges/ContextualFamilyTrees](https://github.com/jlmborges/ContextualFamilyTrees)** (Borges, 2019, _Information Visualization_; upstream `GPL-2.0-or-later`, published here as `GPL-3.0-or-later`, Copyright © 2019–2026 José Luís Cabral de Moura Borges) for offline OAKS v1 hosts.

### Highlights

- **Chronological couple boxes:** Each ancestor couple is drawn on a shared time scale aligned at their marriage line, revealing age differences, longevity, and who outlived whom.
- **Rich family context glyphs:**
  - Solid and dashed union lines with interlocking rings for marriage and divorce, plus outer-edge ticks for previous and subsequent marriages.
  - Dotted endpoints for estimated missing dates and dashed empty boxes when dates are absent.
  - Birth-order **child glyphs** under each couple encoding sex, infant mortality (< 5 yr), minor mortality (5–17 yr), unknown fate, partner without descendants, descendants, and direct ancestors.
- **Pedigree collapse:** Repeated ancestor couples are drawn once with curved Bézier arrows linking every descending branch.
- **Interactive exploration & exports:** Built-in full graphical Legend modal, couple switcher for multiple marriages, wheel zoom & drag pan, click to select, double-click to re-root, EN/PL/PT localization, and **SVG**, **PNG**, and printable HTML exports.
