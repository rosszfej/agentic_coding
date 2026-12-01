/**
 * ac2-runner entry point. Started by the server via
 *   docker exec ac2-ws-<id> node /opt/ac2-runner/index.js --run-id <runId>
 * Reads one RunRequest JSON from stdin, streams NDJSON to stdout, exits 0 when a result was
 * produced (whatever its status) and 1 only when it could not even start.
 * `--run-id` is in argv so the server can signal exactly this process (pkill -f).
 */
import { query } from "@anthropic-ai/claude-agent-sdk";
import { RunRequest } from "@ac2/shared";
import { ndjsonEmitter } from "./emit.js";
import { CliGit } from "./git.js";
import { executeRun } from "./run.js";

async function readStdin(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks).toString("utf8");
}

async function main(): Promise<number> {
  const argRunId = process.argv[process.argv.indexOf("--run-id") + 1] ?? "unknown";
  let req: RunRequest;
  try {
    req = RunRequest.parse(JSON.parse(await readStdin()));
  } catch (err) {
    ndjsonEmitter(argRunId)("runner.error", { message: `invalid RunRequest: ${err instanceof Error ? err.message : String(err)}` });
    return 1;
  }

  const controller = new AbortController();
  for (const sig of ["SIGTERM", "SIGINT"] as const) process.once(sig, () => controller.abort());

  await executeRun(req, {
    query,
    git: new CliGit(req.cwd),
    emit: ndjsonEmitter(req.runId),
    signal: controller.signal,
  });
  return 0;
}

main().then(
  (code) => process.exit(code),
  (err: unknown) => {
    process.stderr.write(`ac2-runner crashed: ${err instanceof Error ? err.stack : String(err)}\n`);
    process.exit(1);
  },
);
