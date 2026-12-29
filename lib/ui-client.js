/**
 * DSH Web Client entry skeleton for `agent-booster-ui`.
 *
 * Designed to mount into DSH Settings → Plugins → Agent Booster (and optionally
 * a compact session sidebar/panel) without hard-locking `@deepseek-ai/*` client
 * package versions. Uses `ctx.get(...)` to avoid self-mount deadlocks.
 *
 * Adjust the slot registration call below if your target DSH release uses a
 * different settings slot identifier (e.g. `settings.section` vs `settings.plugins`).
 */
export const name = "agent-booster-ui-client";

export function apply(ctx) {
  const remote = typeof ctx.get === "function" ? ctx.get("remote") : null;
  const settings = typeof ctx.get === "function" ? ctx.get("settings") : null;
  const slots = typeof ctx.get === "function" ? ctx.get("slots") : null;

  const clientApi = remote && remote.agentBoosterUi ? remote.agentBoosterUi : null;

  const pageDescriptor = {
    id: "agent-booster-ui",
    label: "Agent Booster",
    order: 60,
    async loadSnapshot(filters = {}) {
      if (!clientApi) throw new Error("agentBoosterUi remote namespace unavailable");
      return clientApi.getSnapshot(filters);
    },
    async setMode(mode) {
      if (!clientApi) throw new Error("agentBoosterUi remote namespace unavailable");
      return clientApi.setMode({ mode });
    },
    async saveConstraints(layers) {
      if (!clientApi) throw new Error("agentBoosterUi remote namespace unavailable");
      return clientApi.saveConstraints({ layers });
    },
    async resolveDecision(id, status, chosenOption = null) {
      if (!clientApi) throw new Error("agentBoosterUi remote namespace unavailable");
      return clientApi.resolveDecision({ id, status, chosenOption });
    },
    async getAuditLogs(filters = {}) {
      if (!clientApi) throw new Error("agentBoosterUi remote namespace unavailable");
      return clientApi.getAuditLogs(filters);
    },
  };

  // Register on whichever settings/slot API the running DSH web host exposes.
  if (settings && typeof settings.registerSection === "function") {
    settings.registerSection(pageDescriptor);
    return;
  }
  if (slots && typeof slots.register === "function") {
    slots.register("settings.section", pageDescriptor);
  }
}

export default { name, apply };
