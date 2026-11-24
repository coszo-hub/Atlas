const LABEL = {
  OPERATIONAL: "Operating", PARTIALLY_FUNCTIONAL: "Partially functional", NOT_DEPLOYED: "Not deployed", RETIRED: "Retired",
  SUPERSEDED: "Superseded", RECOVERED: "Recovered", UNCABLED: "Uncabled", FAILED: "Failed", OFFLINE: "Offline", PLANNED: "Planned (COSZO)",
  UNKNOWN: "Status unknown",
};
const GROUP = {
  OPERATIONAL: "operating", PARTIALLY_FUNCTIONAL: "operating", NOT_DEPLOYED: "offline", RETIRED: "offline",
  SUPERSEDED: "offline", RECOVERED: "offline", UNCABLED: "offline", FAILED: "offline", OFFLINE: "offline", PLANNED: "planned", UNKNOWN: "unknown",
};
const n = v => Math.round(v).toLocaleString("en-US");

export const fmtDepth = m => (m == null ? "—" : `${n(m)} m`);
export const fmtRange = (a, b) => (a == null || b == null ? "—" : a === b ? `${n(a)} m` : `${n(a)}–${n(b)} m`);
export const statusLabel = raw => LABEL[raw] ?? raw;
// A moment with its day and year, in UTC ("Nov 16, 2026, 21:00 UTC"): a time alone does not say which day.
export const fmtUtc = iso => `${new Date(iso).toLocaleString("en-US", { year: "numeric", month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZone: "UTC" })} UTC`;
export const statusGroup = raw => GROUP[raw] ?? "unknown";
export const fmtDate = iso => {
  const d = iso ? new Date(iso) : null;
  return d && !Number.isNaN(d.getTime())
    ? d.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" }) : "unknown date";
};
// An archive delay or data age in minutes: "83 min", "2 h 5 min".
export const fmtMinutes = m => (m < 90 ? `${Math.max(0, Math.round(m))} min` : `${Math.floor(m / 60)} h${Math.round(m % 60) ? ` ${Math.round(m % 60)} min` : ""}`);

// A link built from data (the answer service's citations, the gateway's file lists and downloads, the catalog's
// sources) opens only as http(s): a javascript: or data: URL there would run in the page.
export const safeHref = u => (typeof u === "string" && /^https?:\/\//i.test(u.trim()) ? u.trim() : undefined);
