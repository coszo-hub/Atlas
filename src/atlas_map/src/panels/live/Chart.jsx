import { useEffect, useRef } from "react";
import uPlot from "uplot";
import "uplot/dist/uPlot.min.css";
import { inkHex, useTheme } from "../../theme.js";

// uPlot draws on a canvas, so it takes the theme's colours when it is made (and is made again when the theme changes).
const axisFor = theme => {
  const line = a => ({ stroke: theme === "light" ? `rgba(28,27,25,${a * 1.4})` : `rgba(255,255,255,${a})` });
  return { stroke: inkHex("#a8a69d", theme), grid: line(0.06), ticks: line(0.12) };
};

// Taller as the side panel is dragged wider, so a widened panel shows more of the series' shape, not just a longer strip.
export const chartHeight = width => Math.round(Math.min(420, Math.max(200, width * 0.48)));

// points: [[ms, value]]. Or, for several lines on one time axis, lines: { x: [ms], series: [{ label, values, stroke }] },
// where a null value is a gap. Drag across to zoom, double-click to reset (uPlot's own gesture); the legend follows the crosshair.
export default function Chart({ points, lines, unit, label }) {
  const ref = useRef(null), theme = useTheme();
  useEffect(() => {
    const el = ref.current, axis = axisFor(theme);
    const data = lines ? [lines.x.map(t => t / 1000), ...lines.series.map(s => s.values)]
      : [points.map(p => p[0] / 1000), points.map(p => p[1])];
    const series = lines ? lines.series.map(s => ({ label: s.label, stroke: inkHex(s.stroke ?? "#ecebe6", theme), width: 1.5 }))
      : [{ label: label ?? "value", stroke: inkHex("#ecebe6", theme), width: 1.5 }];
    const w0 = el.clientWidth || 400;
    const plot = new uPlot({
      width: w0, height: chartHeight(w0),
      cursor: { drag: { x: true, y: false } },
      scales: { x: { time: true } },
      tzDate: ts => uPlot.tzDate(new Date(ts * 1e3), "Etc/UTC"),   // times in the atlas are UTC
      axes: [{ ...axis }, { ...axis, label: unit ?? "", size: 56 }],
      series: [{ label: "UTC" }, ...series],
    }, data, el);
    // The panel's width changes as its edge is dragged; uPlot sizes in pixels, so follow the container.
    const ro = typeof ResizeObserver === "function" ? new ResizeObserver(() => {
      const w = el.clientWidth;
      if (w && w !== plot.width) plot.setSize({ width: w, height: chartHeight(w) });
    }) : null;
    ro?.observe(el);
    return () => { ro?.disconnect(); plot.destroy(); };
  }, [points, lines, unit, label, theme]);
  return <div ref={ref} className="chart" />;
}
