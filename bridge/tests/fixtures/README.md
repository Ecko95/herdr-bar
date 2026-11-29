# Test fixtures

Hand-written to match herdr 0.9.5's API schema (`AgentInfo`, `WorkspaceInfo` and the `agent_list` /
`workspace_list` responses in `src/api/schema/` of the herdr repo), and the JSON that `herdr agent list`,
`herdr workspace list` and `herdr machine list --json` print.

Replace or extend them with real captures when you can:

```bash
herdr agent list > agent-list.local.json
herdr workspace list > workspace-list.local.json
herdr machine list --json > machine-list.json
herdr api schema --json > api-schema.json
```

The `agent-read.*.txt` screens follow real Claude Code and Codex layouts (input box, status lines, questions) with
made-up text. The secrets in `agent-read.codex-blocked.txt` are fake; they are there to test masking.
