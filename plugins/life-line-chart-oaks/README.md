# Life Line Chart

A time-scaled genealogical chart inspired by the Gramps **LifeLineChartView** addon and the `life_line_chart` layout library. Each person is drawn as a chronological lifespan bar positioned on a shared calendar timeline, making it easy to see overlapping generations, lifespans, marriages, and family branches at a glance.

## Features

- **Ancestor & descendant modes:** Switch between tracing ancestors backward in time and tracing descendants forward from the root person.
- **Real chronological axis:** Lifespans align to calendar years with automatic gridlines and year labels.
- **Smart date estimation:** Missing birth, marriage, and death dates are estimated from family context (parents' marriage, children's births, or expected lifespan) and styled with dashed/faded ends.
- **5 color schemes:** Color lifelines uniquely per person, by surname, by generation, by family branch, or by sex.
- **Flexible layout:** Choose vertical (classic Gramps top-to-bottom timeline) or horizontal (left-to-right) orientation, reverse the time axis, or toggle compact lane packing.
- **Interactive navigation:** Single-click a person to select and inspect them; double-click, press `Enter`, or click **Show chart for this person** to re-root the chart.
- **Exports:** Export clean light-paper SVG, PNG, PDF, or printable HTML.
