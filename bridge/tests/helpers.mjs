import { readFileSync } from "node:fs";

export const fixture = (name) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), "utf8");
export const json = (name) => JSON.parse(fixture(name));

/**
 * A stand-in for the herdr CLI. `machines` maps a machine id ("local" for no --machine) to its agent list answer,
 * or to an Error to make that machine fail.
 */
export function fakeClient({ machines = {}, machineList = [], screen = "", calls = [] } = {}) {
  const key = (m) => m ?? "local";
  return {
    calls,
    machines,
    async agentList(machine) {
      calls.push(["agentList", key(machine)]);
      const answer = machines[key(machine)];
      if (answer instanceof Error) throw answer;
      return structuredClone(answer ?? { id: "x", result: { type: "agent_list", agents: [] } });
    },
    async workspaceList(machine) {
      calls.push(["workspaceList", key(machine)]);
      return key(machine) === "local" ? json("workspace-list.local.json") : { id: "x", result: { type: "workspace_list", workspaces: [] } };
    },
    async machineList() {
      calls.push(["machineList"]);
      return structuredClone(machineList);
    },
    async agentRead(machine, pane, lines) {
      calls.push(["agentRead", key(machine), pane, lines]);
      return screen;
    },
    async agentFocus(machine, pane) {
      calls.push(["agentFocus", key(machine), pane]);
      return { id: "x", result: { type: "ok" } };
    },
    async version() {
      return "0.9.5";
    },
  };
}
