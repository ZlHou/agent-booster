import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  discoverHarnessModels,
  extractModelsFromDshYaml,
  extractModelsFromObject,
  normalizeHarnessModel,
  parseJsonRelaxed,
} from "../lib/harness-models.js";
import { register as registerOpenClaw } from "../lib/openclaw.js";
import * as dshPlugin from "../lib/index.js";

const tmp = mkdtempSync(join(tmpdir(), "ab-harness-models-"));

try {
  // 1. normalizeHarnessModel formatting & edge cases
  assert.equal(normalizeHarnessModel("local-ollama", "qwen3:8b")?.id, "local-ollama/qwen3:8b");
  assert.equal(
    normalizeHarnessModel("opencode-go", "opencode-go/claude-haiku-5-5")?.id,
    "opencode-go/claude-haiku-5-5",
  );
  assert.equal(
    normalizeHarnessModel("openrouter", "moonshotai/kimi-k2")?.id,
    "openrouter/moonshotai/kimi-k2",
  );
  assert.equal(normalizeHarnessModel("", "anthropic/claude-sonnet-4-6")?.id, "anthropic/claude-sonnet-4-6");
  assert.equal(normalizeHarnessModel("", "bare-model-without-provider"), null);
  assert.equal(normalizeHarnessModel("openai", "*"), null);
  assert.equal(normalizeHarnessModel("openai", "{env:MODEL_ID}"), null);

  // 2. OpenClaw JSON5 config discovery
  const ocDir = join(tmp, "openclaw");
  mkdirSync(ocDir, { recursive: true });
  const ocConfigPath = join(ocDir, "openclaw.json");
  writeFileSync(
    ocConfigPath,
    `// OpenClaw JSON5 config
{
  models: {
    providers: {
      ollama: {
        baseUrl: "http://127.0.0.1:11434/v1",
        models: [
          { id: "llama3.2", name: "Llama 3.2" },
          { id: "qwen3:8b" },
        ],
      },
      disabledProv: {
        disabled: true,
        models: [{ id: "should-not-appear" }],
      },
    },
  },
  agents: {
    defaults: {
      model: {
        primary: "anthropic/claude-sonnet-4-6",
        fallbacks: ["openai/gpt-5.4"],
      },
      models: {
        "deepseek/deepseek-reasoner": { alias: "DeepSeek R1" },
      },
    },
  },
}
`,
    "utf8",
  );

  const ocParsed = parseJsonRelaxed(
    `{ /* block comment */ a: 'single', b: [1, 2,], }`,
  );
  assert.deepEqual(ocParsed, { a: "single", b: [1, 2] });

  const ocResult = discoverHarnessModels({
    harness: "openclaw",
    homeDir: join(tmp, "empty-home"),
    cwd: join(tmp, "empty-cwd"),
    env: { OPENCLAW_CONFIG_PATH: ocConfigPath },
  });
  const ocIds = ocResult.models.map((m) => m.id);
  assert.deepEqual(ocIds, [
    "anthropic/claude-sonnet-4-6",
    "deepseek/deepseek-reasoner",
    "ollama/llama3.2",
    "ollama/qwen3:8b",
    "openai/gpt-5.4",
  ]);
  assert.ok(!ocIds.some((id) => id.includes("disabledProv")));

  // 3. DSH YAML configs (settings.yaml + profiles/web/cordis.patch.yml + inline JSON)
  const dshHome = join(tmp, "dsh-home");
  mkdirSync(join(dshHome, "profiles", "web"), { recursive: true });
  writeFileSync(
    join(dshHome, "settings.yaml"),
    `llm-pi-ai:
  providers:
    local-ollama:
      api: openai-completions
      baseURL: http://127.0.0.1:11434/v1
      models:
        - id: qwen3:8b
          name: Qwen3 8B
        - id: deepseek-r1:7b
    starmap:
      api: anthropic-messages
      models:
        - id: glm_for_coding
          name: GLM-5.2
llm-deepseek:
  models:
    - id: deepseek-v4-pro
`,
    "utf8",
  );
  writeFileSync(
    join(dshHome, "profiles", "web", "cordis.patch.yml"),
    `- id: llm-pi-ai
  config:
    providers:
      qiniu-gateway:
        api: openai-completions
        models:
          - id: kimi-k3
- {"id":"llm-pi-ai","config":{"providers":{"opencode-go":{"models":[{"id":"claude-haiku-5-5"}]}}}}
- {"id":"agent-default-model","config":{"provider":"opencode-go","model":"opencode-go/deepseek-v4-flash"}}
`,
    "utf8",
  );

  const dshResult = discoverHarnessModels({
    harness: "dsh",
    homeDir: join(tmp, "empty-home"),
    cwd: join(tmp, "empty-cwd"),
    env: { DSH_HOME: dshHome },
  });
  const dshIds = dshResult.models.map((m) => m.id);
  assert.deepEqual(dshIds, [
    "deepseek/deepseek-v4-pro",
    "local-ollama/deepseek-r1:7b",
    "local-ollama/qwen3:8b",
    "opencode-go/claude-haiku-5-5",
    "opencode-go/deepseek-v4-flash",
    "qiniu-gateway/kimi-k3",
    "starmap/glm_for_coding",
  ]);
  const qwenEntry = dshResult.models.find((m) => m.id === "local-ollama/qwen3:8b");
  assert.equal(qwenEntry.label, "local-ollama/qwen3:8b (Qwen3 8B)");

  // 4. OpenCode JSONC config discovery
  const opencodeDir = join(tmp, "opencode-cwd");
  mkdirSync(opencodeDir, { recursive: true });
  writeFileSync(
    join(opencodeDir, "opencode.jsonc"),
    `{
  // OpenCode config
  "model": "anthropic/claude-sonnet-5-5",
  "providers": {
    "acme": {
      "models": {
        "qwen3-coder": { "name": "Qwen3 Coder" },
        "disabled-model": { "disabled": true },
      },
    },
  },
}
`,
    "utf8",
  );
  const opencodeRes = discoverHarnessModels({
    harness: "opencode",
    homeDir: join(tmp, "empty-home"),
    cwd: opencodeDir,
    env: {},
  });
  assert.deepEqual(
    opencodeRes.models.map((m) => m.id),
    ["acme/qwen3-coder", "anthropic/claude-sonnet-5-5"],
  );

  // 5. Integration: OpenClaw register() returns availableModels in snapshot
  const methods = new Map();
  registerOpenClaw({
    config: {
      models: {
        providers: {
          "local-vllm": {
            models: [{ id: "deepseek-ai/DeepSeek-V4-Flash" }],
          },
        },
      },
    },
    pluginConfig: { stateDir: join(tmp, "oc-state") },
    registerGatewayMethod(name, handler) {
      methods.set(name, handler);
    },
  });
  const snapHandler = methods.get("agent-booster.snapshot");
  const ocSnap = await snapHandler({ params: {} });
  assert.ok(
    ocSnap.availableModels.some((m) => m.id === "local-vllm/deepseek-ai/DeepSeek-V4-Flash"),
    "OpenClaw snapshot should include models from api.config formatted as {provider}/{model_name}",
  );

  // 6. Integration: DSH apply() returns availableModels in uiService.getSnapshot()
  const prevDshHome = process.env.DSH_HOME;
  process.env.DSH_HOME = dshHome;
  try {
    let providedUi = null;
    dshPlugin.apply(
      {
        skills: { registerProvider() {} },
        provide(k, svc) {
          if (k === "agentBoosterUi") providedUi = svc;
        },
      },
      { stateDir: join(tmp, "dsh-state") },
    );
    const dshSnap = await providedUi.getSnapshot();
    assert.ok(
      dshSnap.availableModels.some((m) => m.id === "local-ollama/qwen3:8b"),
      "DSH snapshot should include models from $DSH_HOME formatted as {provider}/{model_name}",
    );
    assert.ok(
      dshSnap.availableModels.some((m) => m.id === "qiniu-gateway/kimi-k3"),
      "DSH snapshot should include models from profiles/web/cordis.patch.yml",
    );
  } finally {
    if (prevDshHome === undefined) delete process.env.DSH_HOME;
    else process.env.DSH_HOME = prevDshHome;
  }

  // Sanity: extractModelsFromDshYaml & extractModelsFromObject handle empty safely
  assert.deepEqual(extractModelsFromDshYaml(""), []);
  assert.deepEqual(extractModelsFromObject(null), []);

  console.log("PASS: Harness config model discovery ({provider}/{model_name}) tests succeeded.");
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
