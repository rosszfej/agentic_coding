/**
 * ac2-runner entry point. Started by the server via
 *   docker exec ac2-ws-<id> node /opt/ac2-runner/index.js --run-id <runId>
 * Reads one RunRequest JSON line from stdin, streams NDJSON to stdout, exits 0 when a result was
 * produced (whatever its status) and 1 only when it could not even start.
 * `--run-id` is in argv so the server can signal exactly this process (pkill -f).
 */
import { query } from "@anthropic-ai/claude-agent-sdk";
import { RunRequest } from "@ac2/shared";
import { ndjsonEmitter } from "./emit.js";
import { CliGit } from "./git.js";
import { executeRun } from "./run.js";

/**
 * Reads the first line only. The server cannot half-close stdin on every platform (Docker on
 * Windows is a named pipe, where ending the write side drops the whole connection), so it sends
 * the request as one line and leaves stdin open; waiting for EOF would hang.
 */
function readRequestLine(): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    const done = () => {
      process.stdin.off("data", onData);
      process.stdin.pause();
      resolve(Buffer.concat(chunks).toString("utf8"));
    };
    const onData = (chunk: Buffer) => {
      const newline = chunk.indexOf(0x0a);
      if (newline === -1) {
        chunks.push(chunk);
        return;
      }
      chunks.push(chunk.subarray(0, newline));
      done();
    };
    process.stdin.on("data", onData);
    process.stdin.once("end", done); // EOF without a newline: take what arrived
    process.stdin.once("error", reject);
  });
}

async function main(): Promise<number> {
  const argRunId = process.argv[process.argv.indexOf("--run-id") + 1] ?? "unknown";
  let req: RunRequest;
  try {
    req = RunRequest.parse(JSON.parse(await readRequestLine()));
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
