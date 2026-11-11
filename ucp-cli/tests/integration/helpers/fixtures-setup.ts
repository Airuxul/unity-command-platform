import { describeFailure, executeCommand } from "#cli/client/ucp-host-client.js";
import type { CliResult } from "#shared/types.js";
import { FIXTURE_MARKER_COMMAND, removeFixtures, writeFixtures } from "./fixtures.js";

/**
 * Vitest globalSetup: installs the shared C# fixtures once before the first test file and
 * compiles only when they changed or are not loaded yet. Teardown removes them again and
 * compiles, so the project is left as it was; UCP_KEEP_FIXTURES=1 leaves them in place, and the
 * next run then starts without a compile.
 */
const COMPILE_TIMEOUT = 240_000;

function project(): string {
  return process.env.UCP_TEST_PROJECT ?? "C:/Project/GameDemo";
}

async function run(
  type: string,
  args: Record<string, unknown> = {},
  timeout = 30_000,
): Promise<CliResult> {
  return executeCommand(type, { project: project(), sessionType: "editor", timeout, args });
}

async function compile(why: string): Promise<void> {
  const started = Date.now();
  const result = await run("compile", {}, COMPILE_TIMEOUT);
  if (!result.ok) throw new Error(`fixtures: compile (${why}) failed: ${describeFailure(result)}`);
  process.stdout.write(`[fixtures] compiled (${why}) in ${Date.now() - started} ms\n`);
}

async function loaded(): Promise<boolean> {
  const help = await run("help", { command: FIXTURE_MARKER_COMMAND });
  return help.ok;
}

export async function setup(): Promise<void> {
  if (process.env.UCP_EDITOR_INTEGRATION !== "1") return;

  const changed = writeFixtures(project());
  if (changed || !(await loaded()))
    await compile(changed ? "fixtures written" : "fixtures not loaded");
  if (!(await loaded()))
    throw new Error(`fixtures: '${FIXTURE_MARKER_COMMAND}' is not a command after compiling.`);
}

export async function teardown(): Promise<void> {
  if (process.env.UCP_EDITOR_INTEGRATION !== "1" || process.env.UCP_KEEP_FIXTURES === "1") return;

  if (removeFixtures(project())) await compile("fixtures removed");
}
