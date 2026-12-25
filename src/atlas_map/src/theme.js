import { useSyncExternalStore } from "react";

// The map's light or dark look, remembered in this browser; dark until the reader picks light. index.html sets the
// saved one on <html> before the first paint, tokens.css has each one's colours, and AtlasScene.setTheme the terrain's.
const KEY = "atlas.theme";
const listeners = new Set();
export const getTheme = () => (document.documentElement.dataset.theme === "light" ? "light" : "dark");

// Mark colours picked for the dark map that are too pale on the light one, and what they are there.
const LIGHT_INK = {
  "#ecebe6": "#3b3a35", "#d9d6cc": "#6b675c", "#c98500": "#a86f00", "#199e70": "#12835c",   // cable and sites, families
  "#ff7a5c": "#cf3f1f", "#a98cff": "#7350e0", "#ffbd59": "#c27400", "#62d7d2": "#0b8f8a",   // faults, fiber routes
  "#4ea8ff": "#1f74d1", "#ff5fa2": "#d42a76", "#7be08a": "#23934a", "#c9b8f0": "#7d63bd",   // earthquakes by faulting
  "#a8a69d": "#5c5a53", "#ffcc85": "#cc6a0a", "#edebe0": "#4d4c46", "#8d8b84": "#6b6860", "#ffcc66": "#9a6200",
};
const inkName = color => `--ink-${color.slice(1)}`;
// For CSS and SVG, a colour that follows the theme by itself; for WebGL and canvas, the colour in one theme.
export const ink = color => (LIGHT_INK[color] ? `var(${inkName(color)}, ${color})` : color);
export const inkHex = (color, theme = getTheme()) => (theme === "light" && LIGHT_INK[color]) || color;

// A THREE.Color for our own shaders, which write it to the screen as it is: linear, so deeper than its hex, which
// suits light added on the dark map; exactly its hex on the light one, to match the legend.
export const setGlow = (c, color, theme) => (theme === "light" ? c.setStyle(inkHex(color, theme), "srgb-linear") : c.set(color));

function apply(theme) {
  const root = document.documentElement;
  root.dataset.theme = theme;
  for (const [dark, light] of Object.entries(LIGHT_INK)) {
    if (theme === "light") root.style.setProperty(inkName(dark), light); else root.style.removeProperty(inkName(dark));
  }
}

export function setTheme(theme) {
  apply(theme);
  try { localStorage.setItem(KEY, theme); } catch { /* private window: not remembered */ }
  for (const fn of listeners) fn();
}

const subscribe = fn => { listeners.add(fn); return () => listeners.delete(fn); };
export const useTheme = () => useSyncExternalStore(subscribe, getTheme);

apply(getTheme());
