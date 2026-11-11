import { beforeAll, describe, expect, it } from "vitest";
import { ok } from "./helpers/content-scenario.js";
import { hasReadyEditorSession } from "./helpers/editor-commands.js";
import { ensureEditMode } from "./helpers/play-mode.js";

/**
 * The agent must not leave objects behind in the Editor. HideAndDontSave objects survive both a
 * domain reload and leaving Play Mode, so each one the agent forgets piles up for as long as the
 * Editor stays open. Before this, every reload left a TestRunnerApi and every Play Mode a hidden
 * RuntimeAgentHost GameObject: 824 and 286 of them after two days of tests.
 */
const runEditorTests = process.env.UCP_EDITOR_INTEGRATION === "1";
const RELOAD_TIMEOUT = 180_000;
const PLACED = "UcpLeaksPlacedHost";
const PLACED_PREFAB = "Assets/UcpLeaksPlacedHost.prefab";

const COUNT = `
var hosts = UnityEngine.Resources.FindObjectsOfTypeAll<Air.UcpAgent.Runtime.RuntimeAgentHost>().Length;
// Only HideAndDontSave ones: Unity never unloads those. The IDE packages make plain ones on every
// reload too, which UnloadUnusedAssets frees, so they are not counted.
var apis = 0;
foreach (var api in UnityEngine.Resources.FindObjectsOfTypeAll<UnityEditor.TestTools.TestRunner.Api.TestRunnerApi>())
    if (api.hideFlags == UnityEngine.HideFlags.HideAndDontSave) apis++;
var agents = 0;
foreach (var go in UnityEngine.Resources.FindObjectsOfTypeAll<UnityEngine.GameObject>())
    if (go.name == "UcpRuntimeAgent") agents++;
return hosts + "," + apis + "," + agents;
`;

type Counts = { hosts: number; apis: number; agents: number };

async function counts(): Promise<Counts> {
  const [hosts, apis, agents] = String((await ok("exec", { code: COUNT })).result)
    .split(",")
    .map(Number);
  return { hosts, apis, agents };
}

async function reload(): Promise<void> {
  await ok("exec", { code: "UnityEditor.EditorUtility.RequestScriptReload(); return 0;" });
  // Waits behind the reload: the Editor answers again once it has finished.
  await ok("ping", {}, RELOAD_TIMEOUT);
}

describe.skipIf(!runEditorTests)("leaked Editor objects (Unity required)", () => {
  beforeAll(async () => {
    if (!(await hasReadyEditorSession())) {
      throw new Error(
        "No ready Unity Editor session. Open the test project in Unity, wait for compile, then re-run with UCP_EDITOR_INTEGRATION=1",
      );
    }
    await ensureEditMode();
  });

  it(
    "a domain reload leaves no extra hidden TestRunnerApi behind",
    async () => {
      await reload();
      const before = await counts();
      await reload();
      await reload();
      const after = await counts();
      expect(
        after.apis,
        `TestRunnerApi before ${before.apis}, after two reloads ${after.apis}`,
      ).toBe(before.apis);
    },
    RELOAD_TIMEOUT * 3,
  );

  it(
    "a reload in Edit Mode destroys runtime agents left from before",
    async () => {
      await ensureEditMode();
      // What an older ucp-agent left behind: a hidden agent nobody destroys.
      await ok("exec", {
        code: `var go = new UnityEngine.GameObject("UcpRuntimeAgent") { hideFlags = UnityEngine.HideFlags.HideAndDontSave };
go.AddComponent<Air.UcpAgent.Runtime.RuntimeAgentHost>();
return 0;`,
      });
      expect((await counts()).hosts).toBeGreaterThan(0);
      await reload();
      // afterAssemblyReload cleans up before the Editor answers the ping that waited for the reload.
      const after = await counts();
      expect(after.hosts).toBe(0);
      expect(after.agents).toBe(0);
    },
    RELOAD_TIMEOUT,
  );

  it(
    "a reload leaves a host the project placed in a scene or on a prefab alone",
    async () => {
      await ensureEditMode();
      // A scratch scene, so the project's open scene is not dirtied; a prefab asset beside it.
      await ok("exec", {
        code: `var scene = UnityEditor.SceneManagement.EditorSceneManager.NewScene(
    UnityEditor.SceneManagement.NewSceneSetup.EmptyScene, UnityEditor.SceneManagement.NewSceneMode.Additive);
var placed = new UnityEngine.GameObject("${PLACED}");
UnityEngine.SceneManagement.SceneManager.MoveGameObjectToScene(placed, scene);
placed.AddComponent<Air.UcpAgent.Runtime.RuntimeAgentHost>();
var template = new UnityEngine.GameObject("${PLACED}Prefab");
template.AddComponent<Air.UcpAgent.Runtime.RuntimeAgentHost>();
UnityEditor.PrefabUtility.SaveAsPrefabAsset(template, "${PLACED_PREFAB}");
UnityEngine.Object.DestroyImmediate(template);
// Loaded, so FindObjectsOfTypeAll sees the asset's host too.
UnityEditor.AssetDatabase.LoadAssetAtPath<UnityEngine.GameObject>("${PLACED_PREFAB}");
var leftover = new UnityEngine.GameObject("UcpRuntimeAgent") { hideFlags = UnityEngine.HideFlags.HideAndDontSave };
leftover.AddComponent<Air.UcpAgent.Runtime.RuntimeAgentHost>();
return 0;`,
      });

      try {
        await reload();
        const kept = String(
          (
            await ok("exec", {
              code: `var inScene = UnityEngine.GameObject.Find("${PLACED}");
var asset = UnityEditor.AssetDatabase.LoadAssetAtPath<UnityEngine.GameObject>("${PLACED_PREFAB}");
return (inScene != null && inScene.GetComponent<Air.UcpAgent.Runtime.RuntimeAgentHost>() != null) + ","
    + (asset != null && asset.GetComponent<Air.UcpAgent.Runtime.RuntimeAgentHost>() != null);`,
            })
          ).result,
        );
        expect(kept, "scene host, prefab host").toBe("True,True");
        // The hidden leftover made next to them is still destroyed.
        expect((await counts()).agents).toBe(0);
      } finally {
        await ok("exec", {
          code: `var placed = UnityEngine.GameObject.Find("${PLACED}");
if (placed != null)
    UnityEditor.SceneManagement.EditorSceneManager.CloseScene(placed.scene, true);
UnityEditor.AssetDatabase.DeleteAsset("${PLACED_PREFAB}");
return 0;`,
        });
      }
    },
    RELOAD_TIMEOUT,
  );

  it("leaving Play Mode destroys the runtime agent", async () => {
    await ensureEditMode();
    const before = await counts();
    expect(before.hosts, "a runtime agent is left over in Edit Mode").toBe(0);

    try {
      for (let i = 0; i < 2; i++) {
        await ok("play", {}, 120_000);
        const playing = await counts();
        expect(playing.hosts, "Play Mode runs one runtime agent").toBe(1);
        await ok("stop", {}, 120_000);
      }
    } finally {
      // A failed check inside Play Mode must not leave the Editor playing for the next file.
      await ensureEditMode();
    }

    const after = await counts();
    expect(after.hosts).toBe(0);
    expect(after.agents).toBe(0);
  }, 300_000);
});
