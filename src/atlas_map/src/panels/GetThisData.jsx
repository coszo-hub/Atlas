import { useState } from "react";
import { snippetFor } from "./snippets.js";
import { safeHref } from "../data/format.js";

// The RCA QA/QC site's plots are not offered (removed 2026-12-18); the bundle keeps the route for the status line's data age.
export default function GetThisData({ sensor }) {
  const [copied, setCopied] = useState(null);
  const routes = sensor.access.filter(a => a.kind !== "qaqc");
  if (!routes.length) return <section className="gtd"><h3>Get this data</h3><p className="muted">No access route is documented for this sensor yet.</p></section>;
  return (
    <section className="gtd"><h3>Get this data</h3>
      {routes.map((a, i) => {
        const snip = snippetFor(a, sensor);
        return (
          <div key={i} className="route">
            <a href={safeHref(a.url)} target="_blank" rel="noreferrer">{a.label}</a>
            <p>{a.how}</p>
            {snip && (<details className="snippet"><summary className="snip-head"><span>{snip.label}</span>
              <button onClick={e => { e.preventDefault(); navigator.clipboard?.writeText(snip.code); setCopied(i); }}>{copied === i ? "Copied" : "Copy"}</button></summary>
              <pre className="mono">{snip.code}</pre></details>)}
          </div>
        );
      })}
    </section>
  );
}
