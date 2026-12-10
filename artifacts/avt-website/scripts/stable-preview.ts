import type { Plugin } from "vite";

/**
 * Android's external gallery can suspend the preview WebSocket. Vite's client
 * interprets a lost connection as a server restart and reloads on reconnect,
 * even when no source changed. Never navigate away from selected media/work.
 * React HMR remains available; full refreshes require the user's reload action.
 * This development-only transform does not change the published application.
 */
export function stablePreview(): Plugin {
  return {
    name: "avt-stable-preview",
    enforce: "post",
    apply: "serve",
    transform(code, id) {
      if (!/\/vite\/dist\/client\/client\.mjs(?:\?|$)/.test(id.replaceAll("\\", "/"))) return;
      return {
        code: code.replaceAll("location.reload()", 'console.info("[AVT preview] Automatic reload suppressed; refresh manually when no work is running.")'),
        map: null,
      };
    },
  };
}
