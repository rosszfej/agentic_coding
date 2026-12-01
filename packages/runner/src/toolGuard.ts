import type { HookCallback, HookJSONOutput } from "@anthropic-ai/claude-agent-sdk";
import { checkBashCommand } from "./bashPolicy.js";
import type { Emit } from "./emit.js";
import type { WritePolicyChecker } from "./writePolicy.js";

/** Tool name → input field holding the target path. */
const WRITE_TOOLS: Record<string, string> = {
  Write: "file_path",
  Edit: "file_path",
  MultiEdit: "file_path",
  NotebookEdit: "notebook_path",
};

const allow: HookJSONOutput = {};
const deny = (reason: string): HookJSONOutput => ({
  hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: reason },
});

/**
 * PreToolUse hook enforcing the write policy and the Bash deny list.
 * A hook (unlike canUseTool) runs for every call, including ones auto-approved by acceptEdits.
 * The denial reason is returned to the model so it can adapt.
 */
export function createToolGuard(policy: WritePolicyChecker, emit: Emit): HookCallback {
  return async (input) => {
    if (input.hook_event_name !== "PreToolUse") return allow;
    const tool = input.tool_name;
    const toolInput = (input.tool_input ?? {}) as Record<string, unknown>;

    const pathField = WRITE_TOOLS[tool];
    if (pathField) {
      const path = toolInput[pathField];
      if (typeof path !== "string") return deny(`${tool} called without a ${pathField}.`);
      const decision = policy.check(path);
      if (!decision.allowed) {
        emit("policy.denied", { tool, path: decision.rel, reason: decision.reason });
        return deny(decision.reason);
      }
      return allow;
    }

    if (tool === "Bash") {
      const command = typeof toolInput.command === "string" ? toolInput.command : "";
      const reason = checkBashCommand(command);
      if (reason) {
        emit("policy.denied", { tool, command, reason });
        return deny(`Command denied by ac2: ${reason}.`);
      }
      emit("bash.command", { command });
    }
    return allow;
  };
}
