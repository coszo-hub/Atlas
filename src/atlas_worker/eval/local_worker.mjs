// The Worker's real answer path as a local server, with a local model (vLLM, any OpenAI-style server) in place of the
// OOI relay: a request for "ooi-gemma-4-26b" is answered by that model, through the same search, prompt and checks as
// the deployed Worker. bank_eval.py and links_eval.py use it when ATLAS_EVAL_WORKER names it.
// Each prompt and the model's own text (before the Worker's edits) are appended to the log, one JSON object a line.
// Usage: ATLAS_API_KEY=... node local_worker.mjs <api origin> <model origin> <log.jsonl> [port, 8799]
import { appendFileSync } from "node:fs";
import { createServer } from "node:http";
import worker from "../src/index.js";

const [api, model, log, port = "8799"] = process.argv.slice(2);

const env = (query) => ({
  ALLOWED_ORIGIN: "https://coszo.org",
  ATLAS_API_ORIGIN: api,
  ATLAS_API_KEY: process.env.ATLAS_API_KEY,
  ATLAS_MAP_GATEWAY_ORIGIN: process.env.ATLAS_MAP_GATEWAY_ORIGIN || "http://127.0.0.1:8787",
  OOI_RELAY_TOKEN: "local",
  OOI_RELAY: {
    fetch: async (_url, init) => {
      const body = { ...JSON.parse(init.body), model: "qwen" }, started = Date.now();
      const upstream = await fetch(`${model}/v1/chat/completions`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
      const text = await upstream.text();
      let out = {};
      try { out = JSON.parse(text); } catch { /* logged as it came */ }
      appendFileSync(log, `${JSON.stringify({ query, prompt: body.messages.map((m) => m.content).join("\n"), status: upstream.status,
        answer: out.choices?.[0]?.message?.content ?? text.slice(0, 500), finish: out.choices?.[0]?.finish_reason, usage: out.usage, ms: Date.now() - started })}\n`);
      return new Response(text, { status: upstream.status, headers: { "content-type": "application/json" } });
    },
  },
});

createServer(async (req, res) => {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const body = Buffer.concat(chunks).toString();
  let answer;
  try {
    answer = await worker.fetch(new Request("https://rca-atlas.local/v1/answer", {
      method: "POST", headers: { "content-type": "application/json", origin: "https://coszo.org" }, body,
    }), env(JSON.parse(body).query));
  } catch (error) {
    answer = new Response(JSON.stringify({ error: String(error) }), { status: 500 });
  }
  res.writeHead(answer.status, { "content-type": "application/json" });
  res.end(await answer.text());
}).listen(Number(port), "127.0.0.1", () => console.log(`local Worker on ${port}, model at ${model}`));
