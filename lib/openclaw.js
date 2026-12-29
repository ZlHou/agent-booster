/**
 * OpenClaw plugin entry for agent-booster.
 *
 * Skills are declared statically in openclaw.plugin.json ("skills": ["./skills"]),
 * so no runtime filesystem, network, subprocess, or environment access is needed.
 */
export const id = "agent-booster-review";
export const name = "Agent Booster";

export function register(_api) {
	// Skill content is loaded by OpenClaw directly from openclaw.plugin.json -> skills.
}

export default { id, name, register };
