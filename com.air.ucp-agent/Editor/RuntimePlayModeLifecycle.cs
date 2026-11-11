using Air.UcpAgent.Runtime;
using UnityEditor;

namespace Air.UcpAgent.Editor
{
    [InitializeOnLoad]
    static class RuntimePlayModeLifecycle
    {
        static RuntimePlayModeLifecycle()
        {
            EditorApplication.playModeStateChanged += OnPlayModeStateChanged;

            // Also after each reload in Edit Mode: agents an older ucp-agent leaked would stay in
            // the Editor until the next Play Mode otherwise. This runs once the reload is done,
            // before the Editor takes its first command.
            AssemblyReloadEvents.afterAssemblyReload += () =>
            {
                if (!EditorApplication.isPlayingOrWillChangePlaymode)
                    RuntimeAgentHost.DestroyLeftovers();
            };
        }

        static void OnPlayModeStateChanged(PlayModeStateChange state)
        {
            if (state == PlayModeStateChange.ExitingPlayMode)
                RuntimeAgentHost.ShutdownForPlayModeExit();
            else if (state == PlayModeStateChange.EnteredEditMode)
                RuntimeAgentHost.DestroyLeftovers();
        }
    }
}
