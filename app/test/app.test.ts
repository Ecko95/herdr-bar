import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { setImmediate as settle } from "node:timers/promises";
import {
  type Agent,
  type State,
  alertId,
  ascii,
  isState,
  isUnchanged,
  ALERT_GRACE_S,
  nextAlert,
  parseHosts,
  place,
  pruneAcknowledged,
  screenAgents,
  shortHost,
  summary,
  visibleAgents,
} from "../src/model.ts";
import { alertScreen, backScreen, detailScreen, herdScreen, listScreen, listTop, setupBack, type Element } from "../src/screens.ts";
import { COLORS, iconData } from "../src/icons.ts";
import manifest from "../src/appmeta/manifest.json" with { type: "json" };
import settings from "../src/appmeta/settings.json" with { type: "json" };

const agent = (over: Partial<Agent>): Agent => ({
  key: "local/w1:p1",
  machine: "local",
  pane: "w1:p1",
  agent: "claude",
  name: "claude",
  workspace: "api",
  status: "working",
  since: 1000,
  revision: 1,
  ...over,
});

function stateOf(agents: Agent[]): State {
  const counts = { blocked: 0, working: 0, done: 0, idle: 0 };
  for (const a of agents) counts[a.status] += 1;
  return {
    api: 1,
    v: 2,
    now: 1100,
    counts,
    machines: [
      { id: "local", label: "Local", reachable: true },
      { id: "m1", label: "build-box", reachable: true },
    ],
    agents,
  };
}

const herd = stateOf([
  agent({ key: "m1/w1:p1", machine: "m1", agent: "codex", name: "reviewer", status: "blocked", since: 1050 }),
  agent({ key: "local/w2:p1", pane: "w2:p1", agent: "pi", name: "pi", status: "done", workspace: "docs" }),
  agent({}),
  agent({ key: "local/w3:p1", pane: "w3:p1", agent: "gemini", name: "gemini", status: "idle" }),
]);

// The firmware renders printable ASCII only, and ids must keep their type.
function checkElements(elements: Element[]) {
  const ids = new Set<string>();
  for (const e of elements) {
    assert.ok(!ids.has(e.id), `duplicate id ${e.id}`);
    ids.add(e.id);
    if (e.type === "text") assert.match(String(e.text), /^[\x20-\x7e]*$/, `${e.id} is not ASCII`);
    if (e.id.endsWith("_icon")) assert.equal(e.type, "xpmbitmap", e.id);
    if (e.id.endsWith("_timer")) assert.equal(e.type, "countdown", e.id);
    const x = Number(e.x);
    const y = Number(e.y);
    if (e.display === "back") assert.ok(x >= 0 && x < 148 && y >= 0 && y < 80, `${e.id} off the back screen at ${x},${y}`);
    else assert.ok(x >= 0 && x < 72 && y >= 0 && y < 16, `${e.id} off the front screen at ${x},${y}`);
  }
}

test("manifest fits the catalog rules", () => {
  assert.ok(JSON.stringify(manifest).length < 512);
  assert.match(manifest.id, /^[a-z0-9_-]+(\.[a-z0-9_-]+){2,}$/);
  assert.ok(manifest.id.length <= 32, "busy-cli allows 32 characters");
  assert.ok(!manifest.id.startsWith("app.busy."));
  assert.match(manifest.name, /^[A-Za-z0-9 !?&'()+,\-./:#$%@_]{1,32}$/);
  assert.match(manifest.version, /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/);
  assert.match(manifest.api_version, /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/);
  assert.equal((manifest as { debug?: boolean }).debug, undefined);
  assert.equal(settings.fields.token.sensitive, true);
});

test("hosts: commas, schemes and the default port", () => {
  assert.deepEqual(parseHosts("192.168.1.20, 10.0.4.21:9000,"), ["http://192.168.1.20:8791", "http://10.0.4.21:9000"]);
  assert.deepEqual(parseHosts("https://bridge.lan:443/"), ["https://bridge.lan:443"]);
  assert.deepEqual(parseHosts(""), []);
  assert.equal(shortHost("http://192.168.1.20:8791"), "192.168.1.20");
  assert.equal(shortHost("http://10.0.4.21:9000"), "10.0.4.21:9000");
});

test("text is made ASCII and cut", () => {
  assert.equal(ascii("pi · docs"), "pi ? docs");
  assert.equal(ascii("x".repeat(100), 10), "x".repeat(10));
});

test("state validation", () => {
  assert.equal(isState(herd), true);
  assert.equal(isState({ v: 1 }), false);
  assert.equal(isUnchanged({ api: 1, v: 3, now: 1, unchanged: true }), true);
  assert.equal(isUnchanged(herd), false);
});

test("place names the machine for remote agents and the workspace for local ones", () => {
  assert.equal(place(herd.agents[0]!, herd.machines), "build-box");
  assert.equal(place(herd.agents[1]!, herd.machines), "docs");
});

test("idle agents can be hidden", () => {
  assert.equal(visibleAgents(herd, true).length, 4);
  assert.deepEqual(visibleAgents(herd, false).map((a) => a.name), ["reviewer", "pi", "claude"]);
});

test("alerts: one per blocked spell, newest first, forgotten when it ends", () => {
  const seen = new Set<string>();
  const two = stateOf([
    agent({ key: "a", status: "blocked", since: 10 }),
    agent({ key: "b", status: "blocked", since: 20 }),
  ]);
  assert.equal(nextAlert(two, seen)?.key, "b");
  seen.add(alertId(two.agents[1]!));
  assert.equal(nextAlert(two, seen)?.key, "a");
  seen.add(alertId(two.agents[0]!));
  assert.equal(nextAlert(two, seen), null);
  // b answers, then blocks again later: a new spell, a new alert.
  const again = stateOf([agent({ key: "a", status: "blocked", since: 10 }), agent({ key: "b", status: "blocked", since: 90 })]);
  pruneAcknowledged(again, seen);
  assert.equal(seen.size, 1);
  assert.equal(nextAlert(again, seen)?.key, "b");
});

test("an agent blocked for less than the grace period does not alert yet", () => {
  const state = stateOf([agent({ key: "a", status: "blocked", since: 1000 })]);
  assert.equal(nextAlert(state, new Set(), 1000 + ALERT_GRACE_S - 1), null);
  assert.equal(nextAlert(state, new Set(), 1000 + ALERT_GRACE_S)?.key, "a");
  assert.equal(nextAlert(state)?.key, "a", "without a clock, as the summary asks, it counts at once");
});

test("Start on an alert focuses that agent on the computer", async (t) => {
  const blocked = agent({ key: "local/w1:p2", pane: "w1:p2", name: "reviewer", status: "blocked" });
  const app = await startApp(t, stateOf([blocked]));
  assert.equal(app.elements.get("a_title")?.text, "reviewer needs you");
  app.press("start");
  await settle();
  assert.deepEqual(app.actions, [{ path: "/v1/agent/local/w1%3Ap2/action", body: { action: "focus" } }]);
});

test("the back follows the active alert, then the newest blocked agent", () => {
  const older = agent({ key: "codex", status: "blocked", since: 10 });
  const newer = agent({ key: "claude", status: "blocked", since: 20 });
  const two = stateOf([older, newer]);

  assert.equal(screenAgents(two, nextAlert(two, new Set()), null).back, newer);
  assert.equal(screenAgents(two, older, null).back, older, "an older alert can still be on the front");
  assert.equal(screenAgents(two, null, null).back, newer, "the question stays after acknowledgement");
});

test("detail of a different agent still reads the blocked agent for the back", () => {
  const blocked = herd.agents[0]!;
  const detail = herd.agents[1]!;
  assert.deepEqual(screenAgents(herd, null, detail), { back: blocked, detail });
  assert.deepEqual(screenAgents(herd, null, blocked), { back: blocked, detail: null });
  assert.deepEqual(screenAgents(herd, blocked, detail), { back: blocked, detail: null });
});

test("the summary line says what matters most", () => {
  assert.deepEqual(summary(herd), { text: "reviewer needs you - build-box", status: "blocked" });
  assert.deepEqual(summary(stateOf([agent({ status: "done" }), agent({ key: "x" })])), { text: "claude done - api", status: "done" });
  assert.deepEqual(summary(stateOf([agent({}), agent({ key: "x" })])), { text: "2 working", status: "working" });
  assert.deepEqual(summary(stateOf([])), { text: "No agents", status: null });
  const twoBlocked = stateOf([agent({ status: "blocked" }), agent({ key: "x", status: "blocked" })]);
  assert.equal(summary(twoBlocked).text, "claude needs you - api +1");
});

test("the herd summary names the same newest blocked agent as the back", () => {
  const older = agent({ name: "codex", status: "blocked", since: 10 });
  const newer = agent({ key: "m1/w1:p2", machine: "m1", name: "claude", status: "blocked", since: 20 });
  const two = stateOf([older, newer]);

  assert.equal(screenAgents(two, null, null).back, newer);
  assert.deepEqual(summary(two), { text: "claude needs you - build-box +1", status: "blocked" });
});

async function startApp(t: TestContext, initial: State) {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
  const elements = new Map<string, Element>();
  const reads: { pane: string; finish: (line: string) => void }[] = [];
  const actions: { path: string; body: unknown }[] = [];
  let stateReply = Promise.withResolvers<Response>();
  let input!: (event: BusyInputEvent) => void;
  Object.assign(globalThis, {
    __BUSY_ADDR__: "device.test",
    listen: (_type: string, handler: typeof input) => {
      input = handler;
      return () => {};
    },
  });
  t.after(() => {
    Reflect.deleteProperty(globalThis, "__BUSY_ADDR__");
    Reflect.deleteProperty(globalThis, "listen");
  });
  t.mock.method(globalThis, "fetch", async (url: string, init?: RequestInit) => {
    const path = new URL(url).pathname;
    if (path === "/api/apps/settings") return Response.json({ values: { host: "bridge.test:19000", token: ["test", "token"].join("-"), sound: false } });
    if (path === "/api/display/draw") {
      const body = JSON.parse(String(init?.body));
      for (const id of body.element_ids ?? []) elements.delete(id);
      for (const element of body.elements ?? []) elements.set(element.id, element);
      return new Response("");
    }
    if (path === "/v1/state") return stateReply.promise;
    if (path.endsWith("/action")) {
      actions.push({ path, body: JSON.parse(String(init?.body)) });
      return Response.json({ ok: true });
    }
    const match = /^\/v1\/agent\/[^/]+\/([^/]+)\/screen$/.exec(path);
    assert.ok(match, `unexpected request: ${path}`);
    const reply = Promise.withResolvers<Response>();
    reads.push({ pane: decodeURIComponent(match[1]!), finish: (line) => reply.resolve(Response.json({ lines: [line] })) });
    return reply.promise;
  });
  async function publish(state: State) {
    stateReply.resolve(Response.json(state));
    stateReply = Promise.withResolvers<Response>();
    await settle();
  }
  async function tickScreens() {
    t.mock.timers.tick(2000);
    await settle();
  }

  await import(`../src/main.ts?${encodeURIComponent(t.name)}`);
  await settle();
  await publish(initial);
  return {
    elements, reads, actions, publish, tickScreens,
    press: (key: "start" | "back") => input({ key, action: "short" }),
    next: () => input({ key: "encoder", action: "counterclockwise", delta: -1 }),
  };
}

test("dismissing an alert immediately restores the open Detail text", async (t) => {
  const working = agent({});
  const blocked = agent({ key: "local/w1:p2", pane: "w1:p2", name: "reviewer", status: "blocked" });
  const app = await startApp(t, stateOf([working]));
  app.press("start");
  app.press("start");
  await app.tickScreens();
  assert.equal(app.reads[0]?.pane, working.pane);
  app.reads[0]!.finish("Working output");
  await settle();
  assert.equal(app.elements.get("d_line")?.text, "Working output");

  await app.publish(stateOf([blocked, working]));
  assert.equal(app.elements.get("a_title")?.text, "reviewer needs you");
  await app.tickScreens();
  assert.deepEqual(app.reads.map((read) => read.pane), [working.pane, blocked.pane]);
  app.reads[1]!.finish("Blocked question");
  await settle();
  app.press("back");
  await settle();
  assert.equal(app.elements.get("d_line")?.text, "Working output");
});

test("Detail waits for the back-screen request before fetching its own text", async (t) => {
  const working = agent({});
  const blocked = agent({ key: "local/w1:p2", pane: "w1:p2", name: "reviewer", status: "blocked" });
  const app = await startApp(t, stateOf([blocked, working]));
  app.press("back");
  app.press("start");
  app.next();
  app.press("start");
  await app.tickScreens();
  assert.deepEqual(app.reads.map((read) => read.pane), [blocked.pane]);

  app.reads[0]!.finish("Blocked question");
  await settle();
  assert.deepEqual(app.reads.map((read) => read.pane), [blocked.pane, working.pane]);
  app.reads[1]!.finish("Working output");
  await settle();
  assert.equal(app.elements.get("d_line")?.text, "Working output");
});

test("herd screen: four counters, blocked pulsing", () => {
  const a = herdScreen(herd, false);
  const b = herdScreen(herd, true);
  checkElements(a);
  assert.deepEqual(a.filter((e) => e.id.endsWith("_n")).map((e) => e.text), ["1", "1", "1", "1"]);
  const blockedA = a.find((e) => e.id === "c0_icon")!;
  const blockedB = b.find((e) => e.id === "c0_icon")!;
  assert.notEqual(blockedA.data, blockedB.data, "the blocked counter pulses");
  assert.equal(a.find((e) => e.id === "c1_icon")!.data, b.find((e) => e.id === "c1_icon")!.data, "the others hold still");
});

test("list screen: two rows, cursor, scrollbar, timers", () => {
  const list = visibleAgents(herd, true);
  const els = listScreen(list, herd, 1, listTop(0, 1, list.length), 0);
  checkElements(els);
  assert.equal(els.filter((e) => e.id.endsWith("_name")).length, 2);
  assert.ok(els.some((e) => e.id === "cursor" && e.y === 8));
  assert.ok(els.some((e) => e.id === "scrollbar"));
  assert.equal(els.find((e) => e.id === "r0_timer")!.timestamp, "1050");
  assert.equal(listTop(0, 3, 4), 2);
  assert.equal(listTop(2, 0, 4), 0);
  assert.equal(listTop(0, 0, 1), 0);
});

test("detail and alert screens", () => {
  const blocked = herd.agents[0]!;
  const d = detailScreen(blocked, herd, "> 1. Yes, run it", 0);
  checkElements(d);
  assert.equal(d.find((e) => e.id === "d_title")!.text, "reviewer - build-box");
  assert.equal(d.find((e) => e.id === "d_line")!.text, "> 1. Yes, run it");
  checkElements(detailScreen(blocked, herd, null, 0));
  const al = alertScreen(blocked, herd, false);
  checkElements(al);
  assert.equal(al.find((e) => e.id === "a_title")!.text, "reviewer needs you");
  assert.equal(al.find((e) => e.id === "a_place")!.text, "build-box");
});

test("back screen: a status icon per agent by machine, and the blocked question", () => {
  const list = visibleAgents(herd, true);
  const plain = backScreen(herd, list, null);
  checkElements(plain);
  const icons = plain.filter((e) => e.id.startsWith("b_i"));
  assert.equal(icons.length, 4);
  assert.ok(icons.every((e) => e.type === "xpmbitmap"), "shapes, not colours: the back display is greyscale");
  const bell = iconData("blocked", COLORS.white);
  assert.equal(icons.filter((e) => e.data === bell).length, herd.counts.blocked, "what needs you is a white bell");
  const withQuestion = backScreen(herd, list, { agent: herd.agents[0]!, lines: ["a", "b", "c", "d"] });
  assert.equal(withQuestion.filter((e) => e.id.startsWith("b_i")).length, 4, "every machine's icons still fit above the question");
  assert.ok(plain.every((e) => e.display === "back"));
  const withLines = backScreen(herd, list, { agent: herd.agents[0]!, lines: ["codex wants to run", "npm publish", "> 1. Yes", "2. No"] });
  checkElements(withLines);
  assert.equal(withLines.filter((e) => e.id.startsWith("b_s")).length, 4);
  // Lots of agents still stay on the screen.
  const crowd = stateOf(Array.from({ length: 120 }, (_, i) => agent({ key: `local/w1:p${i}`, pane: `w1:p${i}` })));
  checkElements(backScreen(crowd, crowd.agents, { agent: crowd.agents[0]!, lines: ["a", "b", "c", "d"] }));
  checkElements(setupBack());
});

test("cut leaves no dangling separator", async () => {
  const { cut } = await import("../src/screens.ts");
  assert.equal(cut("reviewer - build-box", 11), "reviewer");
  assert.equal(cut("short", 11), "short");
});
