import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { expectShapesUnchanged, ok, rejected, run } from "./helpers/content-scenario.js";
import { hasReadyEditorSession } from "./helpers/editor-commands.js";
import { ensureEditMode } from "./helpers/play-mode.js";

/**
 * compile in Play Mode depends on Preferences > General > Script Changes While Playing
 * (EditorPrefs ScriptCompilationDuringPlay). With Recompile After Finished Playing (1) Unity only
 * compiles once play stops, so before this the command sat until its timeout: 240 s in one run.
 * It now fails at once. The other two settings compile during play and are left alone.
 */
const runEditorTests = process.env.UCP_EDITOR_INTEGRATION === "1";
const KEY = "ScriptCompilationDuringPlay";
const RECOMPILE_AND_CONTINUE = 0;
const RECOMPILE_AFTER_FINISHED = 1;
const STOP_AND_RECOMPILE = 2;
const FAST_MS = 5_000;

async function preference(): Promise<number> {
  return Number(
    (await ok("exec", { code: `return UnityEditor.EditorPrefs.GetInt("${KEY}", -1);` })).result,
  );
}

async function setPreference(value: number): Promise<void> {
  await ok("exec", {
    code:
      value < 0
        ? `UnityEditor.EditorPrefs.DeleteKey("${KEY}"); return 0;`
        : `UnityEditor.EditorPrefs.SetInt("${KEY}", ${value}); return 0;`,
  });
}

async function playMode(): Promise<string> {
  // Not ok(): state's shape depends on what the console holds, so it stays out of the snapshot.
  const state = await run("state");
  expect(state.ok, JSON.stringify(state)).toBe(true);
  return String((state.data as Record<string, unknown>).play_mode);
}

describe.skipIf(!runEditorTests)("compile in Play Mode (Unity required)", () => {
  let original = -1;

  beforeAll(async () => {
    if (!(await hasReadyEditorSession())) {
      throw new Error(
        "No ready Unity Editor session. Open the test project in Unity, wait for compile, then re-run with UCP_EDITOR_INTEGRATION=1",
      );
    }
    await ensureEditMode();
    original = await preference();
  });

  afterAll(async () => {
    await ensureEditMode();
    await setPreference(original);
  });

  it("fails at once with Recompile After Finished Playing, and Play Mode goes on", async () => {
    await setPreference(RECOMPILE_AFTER_FINISHED);
    await ok("play", {}, 120_000);
    try {
      for (const [type, args] of [
        ["compile", {}],
        ["refresh", { compile: true }],
      ] as const) {
        const started = Date.now();
        const failed = await rejected(type, args, 90_000);
        const took = Date.now() - started;
        expect(failed.error_code, type).toBe("edit_mode_required");
        expect(failed.message, type).toContain("Recompile After Finished Playing");
        expect(failed.hint, type).toContain("stop");
        expect(took, `${type} took ${took} ms`).toBeLessThan(FAST_MS);
      }

      // A group step fails the same way, before the steps after it run.
      const started = Date.now();
      const group = await rejected("group", { steps: [{ command: "compile", args: {} }] }, 90_000);
      expect(group.error_code).toBe("edit_mode_required");
      expect(Date.now() - started).toBeLessThan(FAST_MS);

      expect(await playMode()).toBe("playing");
    } finally {
      await ensureEditMode();
    }

    // Out of Play Mode the same setting compiles as always.
    await ok("compile", {}, 120_000);
  }, 300_000);

  for (const [name, value] of [
    ["Recompile And Continue Playing", RECOMPILE_AND_CONTINUE],
    ["Stop Playing And Recompile", STOP_AND_RECOMPILE],
    ["the setting unset (Unity's default, Recompile And Continue Playing)", -1],
  ] as const) {
    it(`compiles in Play Mode with ${name}`, async () => {
      await setPreference(value);
      await ok("play", {}, 120_000);
      try {
        const result = await run("compile", {}, 120_000);
        expect(result.ok, JSON.stringify(result)).toBe(true);
      } finally {
        await ensureEditMode();
      }
    }, 300_000);
  }

  // compile's own result, from the Edit Mode compile above; no other file records it.
  it("returns results of the same shape", async () => {
    await expectShapesUnchanged("shapes.compile.json");
  });
});
