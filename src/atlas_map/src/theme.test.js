import { afterEach, describe, expect, it } from "vitest";
import { getTheme, ink, inkHex, setTheme } from "./theme.js";

afterEach(() => { setTheme("dark"); localStorage.clear(); });

describe("theme", () => {
  it("is dark until light is picked, and the pick is remembered", () => {
    expect(getTheme()).toBe("dark");
    setTheme("light");
    expect(getTheme()).toBe("light");
    expect(document.documentElement.dataset.theme).toBe("light");
    expect(localStorage.getItem("atlas.theme")).toBe("light");
  });
  it("darkens the marks too pale for the light map, and leaves the rest", () => {
    expect(ink("#ecebe6")).toBe("var(--ink-ecebe6, #ecebe6)");
    expect(ink("#3987e5")).toBe("#3987e5");
    expect(inkHex("#ecebe6")).toBe("#ecebe6");
    setTheme("light");
    expect(inkHex("#ecebe6")).toBe("#3b3a35");
    expect(document.documentElement.style.getPropertyValue("--ink-ecebe6")).toBe("#3b3a35");
    setTheme("dark");
    expect(document.documentElement.style.getPropertyValue("--ink-ecebe6")).toBe("");
  });
});
