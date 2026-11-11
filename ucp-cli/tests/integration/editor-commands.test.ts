import { beforeAll, describe, expect, it } from "vitest";
import { SCENARIO_COMMANDS, run } from "./helpers/content-scenario.js";
import {
  ALL_EDITOR_COMMANDS,
  EDITOR_COMMAND_ALIASES,
  EDITOR_COMMAND_CASES,
  hasReadyEditorSession,
  runEditorCommand,
} from "./helpers/editor-commands.js";
import { isFixtureName } from "./helpers/fixtures.js";
import { recordShape, recordedShapes } from "./helpers/result-shape.js";

const runEditorTests = process.env.UCP_EDITOR_INTEGRATION === "1";
const includeSlow = process.env.UCP_EDITOR_SLOW === "1";

describe.skipIf(!runEditorTests)("editor commands (Unity required)", () => {
  beforeAll(async () => {
    const ready = await hasReadyEditorSession();
    if (!ready) {
      throw new Error(
        "No ready Unity Editor session. Open the test project in Unity, wait for compile, then re-run with UCP_EDITOR_INTEGRATION=1",
      );
    }
    const { ensureEditMode } = await import("./helpers/play-mode.js");
    await ensureEditMode();
  });

  for (const testCase of EDITOR_COMMAND_CASES) {
    const shouldSkip = testCase.skip && !includeSlow;
    const label = `${testCase.type} — ${testCase.description}`;

    it.skipIf(shouldSkip)(label, async () => {
      const result = await runEditorCommand(testCase);
      if (!result.ok && !testCase.expectFailure) {
        console.error("command failed", testCase.type, result);
      }
      testCase.assert(result);
      expect(result.ok).toBe(!testCase.expectFailure);
      // Slow cases are optional, so recording them would make the snapshot depend on the flags.
      if (result.ok && !testCase.skip && testCase.shape !== false) {
        recordShape(testCase.type, result.data);
      }
    });
  }

  it("returns results of the same shape", async () => {
    await expect(recordedShapes()).toMatchFileSnapshot("./__snapshots__/shapes.editor.json");
  });
});

describe("editor command catalog", () => {
  it("covers every editor command with a case or a scenario", () => {
    const covered = new Set([...EDITOR_COMMAND_CASES.map((c) => c.type), ...SCENARIO_COMMANDS]);
    const untested = ALL_EDITOR_COMMANDS.filter((name) => !covered.has(name));
    expect(untested, "add a case to EDITOR_COMMAND_CASES or SCENARIO_COMMANDS").toEqual([]);
  });

  it("does not reference commands that no longer exist", () => {
    const known = new Set([...ALL_EDITOR_COMMANDS, ...EDITOR_COMMAND_ALIASES]);
    const unknown = [...EDITOR_COMMAND_CASES.map((c) => c.type), ...SCENARIO_COMMANDS].filter(
      (name) => !known.has(name),
    );
    expect(unknown).toEqual([]);
  });

  it("lists each command once", () => {
    expect(new Set(ALL_EDITOR_COMMANDS).size).toBe(ALL_EDITOR_COMMANDS.length);
  });
});

describe.skipIf(!runEditorTests)("editor capability advertisement (Unity required)", () => {
  it("advertises exactly the expected commands, aliases included", async () => {
    const result = await run("help");
    expect(result.ok, String(result.message ?? result.error)).toBe(true);

    const data = (result.data ?? {}) as Record<string, unknown>;
    const live = (data.commands as Array<{ name: string }>)
      .map((c) => c.name)
      .filter((name) => !isFixtureName(name))
      .sort();
    expect(live).toEqual([...ALL_EDITOR_COMMANDS].sort());

    // Aliases only dispatch if the registry advertised them as capabilities too.
    const aliasMap = (data.alias_to_command ?? {}) as Record<string, string>;
    for (const alias of EDITOR_COMMAND_ALIASES) {
      expect(Object.keys(aliasMap), `alias ${alias} missing from catalog`).toContain(alias);
    }
  });

  it("dispatches an alias to its canonical command", async () => {
    const result = await run("commands");
    expect(result.ok, String(result.message ?? result.error)).toBe(true);
    const data = (result.data ?? {}) as Record<string, unknown>;
    expect(Array.isArray(data.commands)).toBe(true);
  });

  it("shows one command's card, by name or alias", async () => {
    const result = await run("help", { command: "recompile" });
    expect(result.ok, String(result.message ?? result.error)).toBe(true);
    const card = (result.data as { command: Record<string, unknown> }).command;
    expect(card.name).toBe("compile");
    expect(card.example).toBe("ucp-cli run compile");
    const codes = (card.errors as Array<{ code: string }>).map((e) => e.code);
    expect(codes).toContain("compile_error");

    const required = await run("help", { command: "prefab_tree" });
    const example = (required.data as { command: { example: string } }).command.example;
    expect(example).toBe(`ucp-cli run prefab_tree --args '{"path":"<path>"}'`);

    const unknown = await run("help", { command: "prefab_treee" });
    expect(unknown.error_code).toBe("unknown_command");
    expect(unknown.hint).toContain("prefab_tree");
  });

  it("renders the cards as markdown", async () => {
    const one = await run("help", { command: "prefab_tree", format: "md" });
    const md = String((one.data as { markdown: string }).markdown);
    expect(md).toMatch(/^## prefab_tree\n/);
    expect(md).toContain("- `--limit`");
    expect(md).toContain("| `node_not_found` |");

    const all = await run("help", { format: "md" });
    const everything = String((all.data as { markdown: string }).markdown);
    for (const name of ALL_EDITOR_COMMANDS) expect(everything).toContain(`## ${name}\n`);
  });
});
