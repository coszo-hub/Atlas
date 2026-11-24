import { describe, expect, it } from "vitest";
import { safeHref } from "./format.js";

describe("a link built from data", () => {
  it("opens only as http(s)", () => {
    expect(safeHref("https://github.com/coszo-hub/chronfix")).toBe("https://github.com/coszo-hub/chronfix");
    expect(safeHref(" http://example.org/a ")).toBe("http://example.org/a");
    for (const bad of ["javascript:alert(1)", " JavaScript:alert(1)", "data:text/html,<b>x</b>", "vbscript:x", "//evil.example", "", null, undefined, 42])
      expect(safeHref(bad)).toBeUndefined();
  });
});
