/**
 * ac2 developer CLI (SPEC §13 M2: "CLI test: run the Coder on a dummy task").
 *
 *   pnpm cli build-image
 *   pnpm cli new-project --name "Hello" --idea "A hello world CLI"
 *   pnpm cli run --project <id|slug> --agent coder --kind build --task "…"
 *   pnpm cli list
 *
 * Uses the same bootstrap as the server (same data dir, DB, secrets, Docker).
 */
import { parseArgs } from "node:util";
import { pino } from "pino";
import { DelegateInput, RunKind, SubAgentId, type ServerEvent } from "@ac2/shared";
import { bootstrap } from "./bootstrap.js";
import { loadConfig } from "./config.js";

const USAGE = `usage:
  cli build-image
  cli new-project --name <name> --idea <text>
  cli run --project <id|slug> --agent <${SubAgentId.options.join("|")}> --kind <${RunKind.options.join("|")}> --task <text> [--json]
  cli list`;

async function main(): Promise<number> {
  const [command, ...rest] = process.argv.slice(2);
  const { values } = parseArgs({
    args: rest,
    options: {
      name: { type: "string" },
      idea: { type: "string" },
      project: { type: "string" },
      agent: { type: "string" },
      kind: { type: "string" },
      task: { type: "string" },
      json: { type: "boolean", default: false },
    },
  });

  const config = loadConfig();
  const boot = bootstrap(config, pino({ level: "warn" }));
  const { ctx, builder } = boot;
  try {
    if (command === "run" || command === "new-project") {
      // Containers reach the LLM only through this process's proxy and its run tokens.
      await boot.startProxy().catch((err: NodeJS.ErrnoException) => {
        throw err.code === "EADDRINUSE"
          ? new Error(`proxy port ${config.proxy.port} is in use: stop the ac2 server (or use the web UI) to run agents from the CLI`)
          : err;
      });
    }
    switch (command) {
      case "build-image": {
        const tail = setInterval(() => {
          const s = builder.status();
          process.stderr.write(`\r${(s.logTail.at(-1) ?? "").slice(0, 120).padEnd(120)}`);
        }, 500);
        try {
          await builder.build();
        } finally {
          clearInterval(tail);
          process.stderr.write("\n");
        }
        console.log("workspace image built");
        return 0;
      }

      case "new-project": {
        if (!values.name || !values.idea) throw new Error("--name and --idea are required");
        const p = await ctx.projects.create({ name: values.name, idea: values.idea });
        console.log(`${p.id}  ${p.slug}  ${ctx.projects.dirOf(p)}`);
        return 0;
      }

      case "list": {
        for (const p of ctx.projects.list()) {
          console.log(`${p.id}  ${p.slug.padEnd(24)} ${p.phase}`);
          for (const r of ctx.runs.list(p.id).slice(0, 5)) {
            console.log(`    ${r.id}  ${r.agent}/${r.kind}  ${r.status}  ${r.commitSha?.slice(0, 8) ?? "-"}  ${r.report?.summary.split("\n")[0] ?? ""}`);
          }
        }
        return 0;
      }

      case "run": {
        const project = values.project && ctx.projects.find(values.project);
        if (!project) throw new Error(`project not found: ${values.project ?? "(missing --project)"}`);
        const input = DelegateInput.parse({ agent: values.agent, kind: values.kind, task: values.task });

        ctx.events.subscribe((e) => printEvent(e, values.json));
        const onSigint = () => void ctx.runs.stopProject(project.id);
        process.once("SIGINT", onSigint);
        const { run, report } = await ctx.runs.run(project.id, input);
        process.off("SIGINT", onSigint);

        console.log(`\n=== run ${run.id}: ${run.status}${run.commitSha ? ` (commit ${run.commitSha.slice(0, 8)})` : ""}`);
        console.log(JSON.stringify(report, null, 2));
        return run.status === "done" ? 0 : 2;
      }

      default:
        console.error(USAGE);
        return 64;
    }
  } finally {
    await boot.close();
  }
}

/** Compact live view of a run: assistant text, tool calls, policy events. */
function printEvent(e: ServerEvent, json: boolean): void {
  if (json) {
    console.log(JSON.stringify(e));
    return;
  }
  if (e.type !== "run.event") return;
  const { type, payload } = e.payload as { type: string; payload: Record<string, unknown> };
  switch (type) {
    case "sdk": {
      const msg = payload as { type: string; message?: { content?: { type: string; text?: string; name?: string; input?: unknown }[] } };
      if (msg.type !== "assistant") return;
      for (const block of msg.message?.content ?? []) {
        if (block.type === "text" && block.text) console.log(`  💬 ${block.text.trim().split("\n").join("\n     ")}`);
        if (block.type === "tool_use") console.log(`  🔧 ${block.name} ${JSON.stringify(block.input).slice(0, 160)}`);
      }
      return;
    }
    case "policy.denied":
    case "policy.reverted":
      console.log(`  ⛔ ${type}: ${JSON.stringify(payload)}`);
      return;
    case "commit":
      console.log(`  📦 commit ${String(payload.sha).slice(0, 8)} ${String(payload.message)}`);
      return;
    case "runner.started":
    case "report.retry":
    case "runner.error":
      console.log(`  • ${type} ${JSON.stringify(payload)}`);
      return;
  }
}

main().then(
  (code) => process.exit(code),
  (err: unknown) => {
    console.error(err instanceof Error ? err.message : err);
    process.exit(1);
  },
);
