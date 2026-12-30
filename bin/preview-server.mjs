#!/usr/bin/env node
/**
 * Standalone loopback-only (127.0.0.1) preview & API server for `agent-booster-ui`.
 * Zero runtime dependencies; reads/writes the exact `.agent-booster/` files used
 * by Agent Booster (`config.json`, `constraints.json`, `queue.json`, `audit.jsonl`).
 *
 * Security hardening (CWE-352 CSRF / DNS rebinding mitigation):
 *   1. Loopback-only bind (`127.0.0.1`).
 *   2. Exact `Host` header validation (`127.0.0.1:<port>` / `localhost:<port>`).
 *   3. Exact `Origin` header validation (required on state-changing requests; foreign rejected).
 *   4. `Content-Type: application/json` enforcement on state-changing requests (`415` otherwise).
 *   5. Cryptographically random startup token required via `Authorization: Bearer <token>`
 *      (or `X-Agent-Booster-Token: <token>`) on every `/api/*` request, never exposed via URL
 *      or unauthenticated endpoints.
 */
import http from "node:http";
import { randomBytes, timingSafeEqual } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createBoosterStore } from "../lib/store.js";
import { discoverHarnessModels } from "../lib/harness-models.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const defaultUiHtmlPath = join(__dirname, "..", "ui", "index.html");

function sendJson(res, status, payload) {
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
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

function safeTokenEquals(provided, expected) {
  if (typeof provided !== "string" || typeof expected !== "string" || !provided || !expected) {
    return false;
  }
  const a = Buffer.from(provided, "utf8");
  const b = Buffer.from(expected, "utf8");
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

function extractAuthToken(req) {
  const authHeader = req.headers.authorization;
  if (typeof authHeader === "string" && authHeader.startsWith("Bearer ")) {
    return authHeader.slice("Bearer ".length).trim();
  }
  const customHeader = req.headers["x-agent-booster-token"];
  if (typeof customHeader === "string") {
    return customHeader.trim();
  }
  return "";
}

function getMediaType(contentTypeHeader) {
  if (typeof contentTypeHeader !== "string") return "";
  return contentTypeHeader.split(";")[0].trim().toLowerCase();
}

export function createPreviewServer(options = {}) {
  const configuredPort = Number(options.port ?? process.env.AGENT_BOOSTER_UI_PORT ?? 4780);
  const stateDir = resolve(options.stateDir || process.env.AGENT_BOOSTER_STATE_DIR || ".agent-booster");
  const uiHtmlPath = options.uiHtmlPath || defaultUiHtmlPath;
  const authToken =
    (typeof options.authToken === "string" && options.authToken.trim()) ||
    (typeof process.env.AGENT_BOOSTER_UI_TOKEN === "string" && process.env.AGENT_BOOSTER_UI_TOKEN.trim()) ||
    randomBytes(32).toString("hex");
  const store = createBoosterStore({ stateDir });

  function getAllowedAuthorities(req) {
    const addr = server.address();
    const activePort = addr && typeof addr === "object" ? addr.port : configuredPort;
    return new Set([`127.0.0.1:${activePort}`, `localhost:${activePort}`]);
  }

  function getAllowedOrigins(req) {
    const origins = new Set();
    for (const host of getAllowedAuthorities(req)) {
      origins.add(`http://${host}`);
    }
    const extraOrigin = options.allowedOrigin || process.env.AGENT_BOOSTER_UI_ORIGIN;
    if (typeof extraOrigin === "string" && extraOrigin.trim()) {
      origins.add(extraOrigin.trim().replace(/\/+$/, ""));
    }
    return origins;
  }

  const server = http.createServer(async (req, res) => {
    try {
      const hostHeader = typeof req.headers.host === "string" ? req.headers.host.trim().toLowerCase() : "";
      if (!hostHeader || !getAllowedAuthorities(req).has(hostHeader)) {
        sendJson(res, 403, { error: "Forbidden host header" });
        return;
      }

      const addr = server.address();
      const activePort = addr && typeof addr === "object" ? addr.port : configuredPort;
      const url = new URL(req.url || "/", `http://127.0.0.1:${activePort}`);
      const method = (req.method || "GET").toUpperCase();

      if (method === "GET" && (url.pathname === "/" || url.pathname === "/index.html")) {
        const html = readFileSync(uiHtmlPath, "utf8");
        res.writeHead(200, {
          "Content-Type": "text/html; charset=utf-8",
          "Cache-Control": "no-store",
          "X-Content-Type-Options": "nosniff",
          "X-Frame-Options": "DENY",
        });
        res.end(html);
        return;
      }

      if (url.pathname.startsWith("/api/")) {
        const originHeader = typeof req.headers.origin === "string" ? req.headers.origin.trim().replace(/\/+$/, "") : "";
        const allowedOrigins = getAllowedOrigins(req);

        if (method !== "GET" && method !== "HEAD") {
          if (!originHeader || !allowedOrigins.has(originHeader)) {
            sendJson(res, 403, { error: "Forbidden or missing Origin header" });
            return;
          }
          if (getMediaType(req.headers["content-type"]) !== "application/json") {
            sendJson(res, 415, { error: "Unsupported Media Type: expected application/json" });
            return;
          }
        } else if (originHeader && !allowedOrigins.has(originHeader)) {
          sendJson(res, 403, { error: "Forbidden Origin header" });
          return;
        }

        const providedToken = extractAuthToken(req);
        if (!safeTokenEquals(providedToken, authToken)) {
          sendJson(res, 401, { error: "Unauthorized: valid management token required" });
          return;
        }
      }

      if (method === "GET" && url.pathname === "/api/snapshot") {
        const filters = {
          decision: url.searchParams.get("decision") || "all",
          severity: url.searchParams.get("severity") || "all",
          action: url.searchParams.get("action") || "all",
          query: url.searchParams.get("query") || "",
          limit: Number(url.searchParams.get("limit") || 100),
        };
        const discovered = discoverHarnessModels({ harness: "auto" });
        sendJson(res, 200, {
          ...store.getSnapshot(filters),
          availableModels: discovered.models,
          modelSources: discovered.sources,
        });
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

  return { server, authToken, stateDir, store };
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const port = Number(process.env.AGENT_BOOSTER_UI_PORT || process.argv[2] || 4780);
  const { server, authToken, stateDir } = createPreviewServer({ port });
  server.listen(port, "127.0.0.1", () => {
    console.log(`Agent Booster UI preview running at http://127.0.0.1:${port} (stateDir: ${stateDir})`);
    console.log(`Management token (enter in UI or send as Authorization: Bearer <token>): ${authToken}`);
  });
}
