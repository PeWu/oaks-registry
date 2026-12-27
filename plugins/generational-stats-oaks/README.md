Generational demographics and longevity report ported from **[wikitree/wikitree-dynamic-tree](https://github.com/wikitree/wikitree-dynamic-tree)** (`views/stats`, MIT license).

### Highlights

- **Ancestors & Descendants modes:** Compute metrics up to 10 generations, with optional **Include Siblings** and **Gender** filtering.
- **Rich demographic columns:** Profile completeness and pedigree collapse, earliest/latest/average birth year, average marriage age, generation length, average lifespan, average children, and average siblings.
- **Overall highlights:** Longest-lived relative (overall, male, female), overall average generation length, and overall average lifespan.
- **Interactive drill-down:** Click any generation row to inspect and sort the exact people in that generation; click any person to select or re-root.
- **Exports:** Standalone **SVG**, **PNG**, and printable HTML reports.

Relative counts use an extra one-hop query even when siblings are hidden. A dash replaces incomplete averages. Overall lifespan pools unrounded durations once per distinct profile. Ages count birthdays (March 1 for February 29 in non-leap years). Estimated dates use ~, bounds use < or >.
