import assert from "node:assert/strict";
import http from "node:http";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createPreviewServer } from "../bin/preview-server.mjs";

function request({ port, method = "GET", path = "/api/snapshot", headers = {}, body = null }) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        hostname: "127.0.0.1",
        port,
        method,
        path,
        headers,
      },
      (res) => {
        let raw = "";
        res.on("data", (chunk) => {
          raw += chunk;
        });
        res.on("end", () => {
          let json = null;
          try {
            json = raw ? JSON.parse(raw) : null;
          } catch {
            json = null;
          }
          resolve({ status: res.statusCode, headers: res.headers, raw, json });
        });
      },
    );
    req.on("error", reject);
    if (body !== null) req.write(body);
    req.end();
  });
}

const tmpDir = mkdtempSync(join(tmpdir(), "ab-preview-sec-"));
const { server, authToken, store } = createPreviewServer({ port: 0, stateDir: tmpDir });

await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const port = server.address().port;
const loopbackOrigin = `http://127.0.0.1:${port}`;
const loopbackHost = `127.0.0.1:${port}`;

try {
  // 1. Missing token on GET /api/snapshot -> 401
  const noTokenGet = await request({
    port,
    method: "GET",
    path: "/api/snapshot",
    headers: { Host: loopbackHost },
  });
  assert.equal(noTokenGet.status, 401);

  // 2. Invalid token on GET /api/snapshot -> 401
  const badTokenGet = await request({
    port,
    method: "GET",
    path: "/api/snapshot",
    headers: { Host: loopbackHost, Authorization: "Bearer wrong-token" },
  });
  assert.equal(badTokenGet.status, 401);

  // 3. Unexpected Host header -> 403
  const badHost = await request({
    port,
    method: "GET",
    path: "/api/snapshot",
    headers: { Host: `evil.example:${port}`, Authorization: `Bearer ${authToken}` },
  });
  assert.equal(badHost.status, 403);

  // 4. Foreign Origin on POST -> 403 (state unchanged)
  const foreignOriginPost = await request({
    port,
    method: "POST",
    path: "/api/mode",
    headers: {
      Host: loopbackHost,
      Origin: "https://attacker.example",
      "Content-Type": "application/json",
      Authorization: `Bearer ${authToken}`,
    },
    body: JSON.stringify({ mode: "progression" }),
  });
  assert.equal(foreignOriginPost.status, 403);
  assert.equal(store.getConfig().mode, "approval");

  // 5. Missing Origin on POST -> 403 (state unchanged)
  const missingOriginPost = await request({
    port,
    method: "POST",
    path: "/api/mode",
    headers: {
      Host: loopbackHost,
      "Content-Type": "application/json",
      Authorization: `Bearer ${authToken}`,
    },
    body: JSON.stringify({ mode: "progression" }),
  });
  assert.equal(missingOriginPost.status, 403);
  assert.equal(store.getConfig().mode, "approval");

  // 6. Unsupported Content-Type (text/plain, form submission) -> 415 (state unchanged)
  for (const ct of ["text/plain", "application/x-www-form-urlencoded"]) {
    const badCt = await request({
      port,
      method: "POST",
      path: "/api/mode",
      headers: {
        Host: loopbackHost,
        Origin: loopbackOrigin,
        "Content-Type": ct,
        Authorization: `Bearer ${authToken}`,
      },
      body: JSON.stringify({ mode: "progression" }),
    });
    assert.equal(badCt.status, 415, `Expected 415 for Content-Type: ${ct}`);
    assert.equal(store.getConfig().mode, "approval");
  }

  // 7. Missing/wrong token on POST with valid Origin & Content-Type -> 401 (state unchanged)
  const badTokenPost = await request({
    port,
    method: "POST",
    path: "/api/mode",
    headers: {
      Host: loopbackHost,
      Origin: loopbackOrigin,
      "Content-Type": "application/json",
      Authorization: "Bearer invalid",
    },
    body: JSON.stringify({ mode: "progression" }),
  });
  assert.equal(badTokenPost.status, 401);
  assert.equal(store.getConfig().mode, "approval");

  // 8. Authorized GET /api/snapshot -> 200
  const okGet = await request({
    port,
    method: "GET",
    path: "/api/snapshot",
    headers: {
      Host: loopbackHost,
      Origin: loopbackOrigin,
      Authorization: `Bearer ${authToken}`,
    },
  });
  assert.equal(okGet.status, 200);
  assert.equal(okGet.json.config.mode, "approval");

  // 9. Authorized POST /api/mode -> 200 & state updated
  const okPost = await request({
    port,
    method: "POST",
    path: "/api/mode",
    headers: {
      Host: loopbackHost,
      Origin: loopbackOrigin,
      "Content-Type": "application/json",
      Authorization: `Bearer ${authToken}`,
    },
    body: JSON.stringify({ mode: "progression" }),
  });
  assert.equal(okPost.status, 200);
  assert.equal(okPost.json.mode, "progression");
  assert.equal(store.getConfig().mode, "progression");

  console.log("PASS: preview-server CSRF & Host/Origin/Content-Type/Token security regression tests succeeded.");
} finally {
  server.close();
  rmSync(tmpDir, { recursive: true, force: true });
}
