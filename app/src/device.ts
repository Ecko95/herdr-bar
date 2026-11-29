// The requests the app makes to the BUSY Bar it runs on, over plain `fetch`.
//
// Not the client from @busy-app/busy-lib: it times requests out through `AbortController`, which is a stub in the
// firmware, and calls `Response.clone()`, which the firmware lacks. These firmware quirks were found and written
// up by the Claude Code Sessions app (github.com/mrlunev/busybar-claude-code, MIT); the pattern below follows it:
// never pass `headers: undefined`, and always read the body so the firmware frees the connection.

export const BASE = `${__BUSY_ADDR__.indexOf("://") >= 0 ? __BUSY_ADDR__ : `http://${__BUSY_ADDR__}`}/api/`;

async function call(method: string, path: string, body?: unknown): Promise<string> {
  const init: RequestInit = { method };
  if (body !== undefined) {
    init.headers = { "Content-Type": "application/json" };
    init.body = JSON.stringify(body);
  }
  const response = await fetch(BASE + path, init);
  const text = await response.text().catch(() => "");
  if (!response.ok) throw new Error(`${method} ${path}: HTTP ${response.status} ${text.slice(0, 80)}`);
  return text;
}

export const device = {
  async draw(params: { application_name: string; priority?: number; elements: unknown[]; led_notification_color?: string }): Promise<void> {
    await call("POST", "display/draw", params);
  },

  /** Without `element_ids`, everything the app drew. The firmware refuses the whole call if one of the ids is gone. */
  async clear(params: { application_name: string; element_ids?: string[] }): Promise<void> {
    // application_name goes in the body only.
    await call("DELETE", "display/draw", params);
  },

  /** Plays one of the firmware's shared sounds: `stock_path` is `shared/<file>.snd`, from apps_assets/shared/sounds/. */
  async play(params: { application_name: string; stock_path: string }): Promise<void> {
    await call("POST", "audio/play", params);
  },

  async settings(appId: string): Promise<Record<string, unknown>> {
    const parsed = JSON.parse(await call("GET", `apps/settings?app_id=${appId}`)) as { values?: Record<string, unknown> };
    return parsed.values ?? {};
  },
};
