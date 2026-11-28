export {}

declare module 'orca' {
  interface PluginRequests {
    'counter.get': { output: { total: number } }
    'counter.add': { input: { by: number }; output: { total: number } }
  }
  interface PluginPanelEvents {
    'counter.changed': { total: number }
  }
}
