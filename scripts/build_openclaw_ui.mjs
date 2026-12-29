#!/usr/bin/env node
/**
 * Zero-dependency builder for OpenClaw Control UI assets.
 * Copies src/openclaw-control-ui.{js,css} into dist/control-ui/<sha256>/
 * and updates openclaw.plugin.json -> controlUi.
 *
 * Usage:
 *   node scripts/build_openclaw_ui.mjs
 *   node scripts/build_openclaw_ui.mjs --check
 */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

const checkOnly = process.argv.includes("--check");
const rootDir = resolve(process.cwd());
const srcJsPath = join(rootDir, "src", "openclaw-control-ui.js");
const srcCssPath = join(rootDir, "src", "openclaw-control-ui.css");
const manifestPath = join(rootDir, "openclaw.plugin.json");
const outBaseDir = join(rootDir, "dist", "control-ui");

const jsContent = readFileSync(srcJsPath);
const cssContent = readFileSync(srcCssPath);
const digest = createHash("sha256").update(jsContent).update("\0").update(cssContent).digest("hex");

const entryRel = `dist/control-ui/${digest}/index.js`;
const styleRel = `dist/control-ui/${digest}/index.css`;
const targetDir = join(outBaseDir, digest);
const targetJs = join(targetDir, "index.js");
const targetCss = join(targetDir, "index.css");

const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
const expectedControlUi = {
  entry: entryRel,
  styles: [styleRel],
};

if (checkOnly) {
  const manifestMatches = JSON.stringify(manifest.controlUi) === JSON.stringify(expectedControlUi);
  const filesExist = existsSync(targetJs) && existsSync(targetCss);
  const jsMatches = filesExist && Buffer.compare(readFileSync(targetJs), jsContent) === 0;
  const cssMatches = filesExist && Buffer.compare(readFileSync(targetCss), cssContent) === 0;
  if (!manifestMatches || !jsMatches || !cssMatches) {
    console.error("OpenClaw Control UI assets or openclaw.plugin.json.controlUi are out of date.");
    process.exit(1);
  }
  console.log(`OpenClaw Control UI assets are up to date (${digest.slice(0, 12)}).`);
  process.exit(0);
}

rmSync(outBaseDir, { recursive: true, force: true });
mkdirSync(targetDir, { recursive: true });
writeFileSync(targetJs, jsContent);
writeFileSync(targetCss, cssContent);

manifest.controlUi = expectedControlUi;
writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + "\n", "utf8");
console.log(`Built OpenClaw Control UI assets: ${entryRel}`);
