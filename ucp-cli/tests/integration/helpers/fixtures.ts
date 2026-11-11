import fs from "node:fs";
import path from "node:path";

/**
 * C# the integration tests need loaded in Unity: probe commands, [UcpFunction] methods, an import
 * counter. They live in one folder that fixtures-setup.ts writes and compiles once per run, so a
 * test file does not pay a domain reload (about 20 s on a long-running Editor) to add its own.
 *
 * A probe that has to be malformed, or that a test adds and removes to observe a compile, stays in
 * its test file: putting it here would change what every other file sees.
 *
 * Every command and function here is named `ucp_fixture_*`; the catalog tests leave those out.
 */
export const FIXTURE_FOLDER = "Assets/UcpTestFixtures";

export const FIXTURE_PREFIX = "ucp_fixture_";

export function isFixtureName(name: string): boolean {
  return name.startsWith(FIXTURE_PREFIX);
}

/** The scratch folder content tests write into; its imports are counted per asset path. */
const COUNTED_FOLDER = "Assets/UcpIntegration/";

const IMPORT_COUNTER = `using UnityEditor;

public sealed class UcpFixtureImportCounter : AssetPostprocessor
{
    static void OnPostprocessAllAssets(string[] imported, string[] deleted, string[] moved, string[] movedFrom)
    {
        foreach (var path in imported)
        {
            if (path.StartsWith("${COUNTED_FOLDER}"))
                SessionState.SetInt("ucp.fixture.imports:" + path, SessionState.GetInt("ucp.fixture.imports:" + path, 0) + 1);
        }
    }
}
`;

const EDITOR_COMMANDS = `using System.Collections.Generic;
using Air.UcpAgent.Cli;
using Air.UcpAgent.Invoke;
using Air.UcpAgent.Params;

public sealed class UcpFixtureContext : CommandContext
{
    public string Seen;
}

[UcpCommand]
public static class UcpFixtureCommand
{
    public static readonly InvokeDescriptor Descriptor = new InvokeDescriptor<EchoParams>(
        "ucp_fixture_command", CommandHostScope.Editor, "test fixture: echoes through its own context");

    public static object Execute(EchoParams p, UcpFixtureContext ctx)
    {
        ctx.Seen = p.Message;
        ctx.Message = "fixture ran";
        return new Dictionary<string, object> { ["seen"] = ctx.Seen, ["id"] = ctx.CommandId };
    }

    public static void Undo(EchoParams p, UcpFixtureContext ctx) { }
}

public static class UcpFixtureFunctions
{
    [UcpFunction("ucp_fixture_add", Description = "adds two numbers", Scope = CommandHostScope.Editor)]
    public static object Add(int a, int b = 2) => new Dictionary<string, object> { ["sum"] = a + b };

    [UcpFunction("ucp_fixture_context", Scope = CommandHostScope.Editor)]
    public static object Context(string label, CommandContext ctx)
    {
        ctx.Message = "context " + label;
        return ctx.CommandId != null;
    }

    [UcpFunction("ucp_fixture_throws", Scope = CommandHostScope.Editor)]
    public static void Throws() => throw new System.InvalidOperationException("fixture failed on purpose");

    [UcpFunction("ucp_fixture_void", Scope = CommandHostScope.Editor)]
    public static void Nothing() { }

    [UcpFunction("ucp_fixture_anywhere", Description = "listed on both hosts")]
    public static object Anywhere() => "here";
}
`;

/** Every command context type, written and read back the way a group journals it. */
const CONTEXT_ROUND_TRIP = `using System;
using System.Collections.Generic;
using System.Linq;
using System.Reflection;
using Air.UcpAgent.Cli;
using Air.UcpAgent.Invoke;
using Newtonsoft.Json;

public static class UcpFixtureContextRoundTrip
{
    [UcpFunction("ucp_fixture_context_roundtrip", Scope = CommandHostScope.Editor)]
    public static object Run()
    {
        var results = new List<Dictionary<string, object>>();
        var types = CommandRegistry.Entries.Select(e => e.ContextType).Where(t => t != typeof(CommandContext)).Distinct();
        foreach (var type in types)
        {
            var ctx = Activator.CreateInstance(type);
            Fill(ctx, 0);
            var json = JsonConvert.SerializeObject(ctx);
            var back = JsonConvert.DeserializeObject(json, type);
            var ignoredEmpty = type.GetProperties(BindingFlags.Public | BindingFlags.Instance)
                .Where(p => p.DeclaringType != typeof(CommandContext) && p.IsDefined(typeof(JsonIgnoreAttribute), true) && !p.PropertyType.IsValueType)
                .All(p => p.GetValue(back) == null);
            results.Add(new Dictionary<string, object>
            {
                ["type"] = type.Name,
                ["same"] = json == JsonConvert.SerializeObject(back),
                ["ignored_empty"] = ignoredEmpty,
                ["json"] = json,
            });
        }

        return new Dictionary<string, object> { ["contexts"] = results };
    }

    static void Fill(object target, int depth)
    {
        foreach (var field in target.GetType().GetFields(BindingFlags.Public | BindingFlags.Instance))
        {
            if (!field.IsDefined(typeof(JsonIgnoreAttribute), true))
                field.SetValue(target, Sample(field.FieldType, field.Name, depth));
        }
    }

    static object Sample(Type type, string name, int depth)
    {
        if (type == typeof(string)) return "s-" + name;
        if (type == typeof(int)) return 7;
        if (type == typeof(bool)) return true;
        if (type == typeof(List<string>)) return new List<string> { "a", "b" };
        if (depth < 3 && type.IsClass && type.GetConstructor(Type.EmptyTypes) != null)
        {
            var value = Activator.CreateInstance(type);
            Fill(value, depth + 1);
            return value;
        }

        return type.IsValueType ? Activator.CreateInstance(type) : null;
    }
}
`;

/** Outside an Editor folder: a project's own runtime command, compiled into the player assembly. */
const RUNTIME_COMMAND = `using System.Collections.Generic;
using Air.UcpAgent.Cli;
using Air.UcpAgent.Invoke;

[UcpCommand]
public static class UcpFixtureRuntimeCommand
{
    public static readonly InvokeDescriptor Descriptor = new InvokeDescriptor(
        "ucp_fixture_runtime", CommandHostScope.Runtime, "test fixture: a project runtime command");

    public static object Execute(CommandContext ctx)
    {
        ctx.Message = "project runtime";
        return new Dictionary<string, object> { ["where"] = "runtime" };
    }
}
`;

export const FIXTURE_FILES: Readonly<Record<string, string>> = {
  [`${FIXTURE_FOLDER}/Editor/UcpFixtureImportCounter.cs`]: IMPORT_COUNTER,
  [`${FIXTURE_FOLDER}/Editor/UcpFixtureCommands.cs`]: EDITOR_COMMANDS,
  [`${FIXTURE_FOLDER}/Editor/UcpFixtureContextRoundTrip.cs`]: CONTEXT_ROUND_TRIP,
  [`${FIXTURE_FOLDER}/UcpFixtureRuntimeCommand.cs`]: RUNTIME_COMMAND,
};

/** A fixture command every file can check for, to tell whether the fixtures are loaded. */
export const FIXTURE_MARKER_COMMAND = "ucp_fixture_command";

function projectFile(project: string, assetPath: string): string {
  return path.join(project, ...assetPath.split("/"));
}

/**
 * Writes the fixtures into `project`. Returns true when anything on disk changed: a file was
 * new or different, or one that is no longer a fixture was removed. Unchanged files keep their
 * timestamps, so Unity has nothing to import.
 */
export function writeFixtures(project: string): boolean {
  let changed = false;
  const wanted = new Set(
    Object.keys(FIXTURE_FILES).map((p) => path.normalize(projectFile(project, p))),
  );
  for (const [assetPath, text] of Object.entries(FIXTURE_FILES)) {
    const file = projectFile(project, assetPath);
    if (fs.existsSync(file) && fs.readFileSync(file, "utf8") === text) continue;
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text);
    changed = true;
  }

  const root = projectFile(project, FIXTURE_FOLDER);
  for (const file of listFiles(root)) {
    if (file.endsWith(".cs") && !wanted.has(path.normalize(file))) {
      fs.rmSync(file, { force: true });
      fs.rmSync(`${file}.meta`, { force: true });
      changed = true;
    }
  }

  return changed;
}

/** Removes the fixture folder. Returns true when there was one. */
export function removeFixtures(project: string): boolean {
  const root = projectFile(project, FIXTURE_FOLDER);
  if (!fs.existsSync(root)) return false;
  fs.rmSync(root, { recursive: true, force: true });
  fs.rmSync(`${root}.meta`, { force: true });
  return true;
}

function listFiles(dir: string): string[] {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    return entry.isDirectory() ? listFiles(full) : [full];
  });
}
