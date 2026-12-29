#!/usr/bin/env node
/**
 * Standalone loopback-only (127.0.0.1) preview & API server for `agent-booster-ui`.
 * Zero runtime dependencies; reads/writes the exact `.agent-booster/` files used
 * by Agent Booster v1.2.0 (`config.json`, `constraints.json`, `queue.json`, `audit.jsonl`).
 */
import http from "node:http";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createBoosterStore } from "../lib/store.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const uiHtmlPath = join(__dirname, "..", "ui", "index.html");

const port = Number(process.env.AGENT_BOOSTER_UI_PORT || process.argv[2] || 4780);
const stateDir = resolve(process.env.AGENT_BOOSTER_STATE_DIR || ".agent-booster");
const store = createBoosterStore({ stateDir });

function sendJson(res, status, payload) {
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
  });
  res.end(JSON.stringify(payload));
}

function readBody(req) {
  return new Promise((resolveBody, reject) => {
    let raw = "";
    req.on("data", (chunk) => {
      raw += chunk;
      if (raw.length > 1024 * 1024) {
        reject(new Error("Request body too large"));
        req.destroy();
      }
    });
    req.on("end", () => {
      if (!raw.trim()) return resolveBody({});
      try {
        resolveBody(JSON.parse(raw));
      } catch (err) {
        reject(new Error(`Invalid JSON body: ${err.message}`));
      }
    });
    req.on("error", reject);
  });
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url || "/", `http://127.0.0.1:${port}`);
    const method = req.method || "GET";

    if (method === "GET" && (url.pathname === "/" || url.pathname === "/index.html")) {
      const html = readFileSync(uiHtmlPath, "utf8");
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" });
      res.end(html);
      return;
    }

    if (method === "GET" && url.pathname === "/api/snapshot") {
      const filters = {
        decision: url.searchParams.get("decision") || "all",
        severity: url.searchParams.get("severity") || "all",
        action: url.searchParams.get("action") || "all",
        query: url.searchParams.get("query") || "",
        limit: Number(url.searchParams.get("limit") || 100),
      };
      sendJson(res, 200, store.getSnapshot(filters));
      return;
    }

    if (method === "POST" && url.pathname === "/api/mode") {
      const body = await readBody(req);
      sendJson(res, 200, store.setMode(body.mode));
      return;
    }

    if (method === "POST" && url.pathname === "/api/constraints") {
      const body = await readBody(req);
      sendJson(res, 200, store.saveConstraints(body.layers || {}));
      return;
    }

    if (method === "POST" && url.pathname.startsWith("/api/queue/") && url.pathname.endsWith("/resolve")) {
      const id = decodeURIComponent(url.pathname.slice("/api/queue/".length, -"/resolve".length));
      const body = await readBody(req);
      sendJson(res, 200, store.resolveDecision(id, body));
      return;
    }

    if (method === "GET" && url.pathname === "/api/audit") {
      const filters = {
        decision: url.searchParams.get("decision") || "all",
        severity: url.searchParams.get("severity") || "all",
        action: url.searchParams.get("action") || "all",
        query: url.searchParams.get("query") || "",
        limit: Number(url.searchParams.get("limit") || 100),
      };
      sendJson(res, 200, store.getAuditLogs(filters));
      return;
    }

    sendJson(res, 404, { error: "Not found" });
  } catch (err) {
    sendJson(res, 400, { error: err instanceof Error ? err.message : String(err) });
  }
});

server.listen(port, "127.0.0.1", () => {
  console.log(`Agent Booster UI preview running at http://127.0.0.1:${port} (stateDir: ${stateDir})`);
});
