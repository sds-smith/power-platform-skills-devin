# Draft issue for microsoft/power-platform-skills (not filed — for the maintainer of this repo to review and post)

**Title:** MCP launchers fail in Devin: `PLUGIN_ROOT` / `CLAUDE_PLUGIN_ROOT` are not set in the server environment

**Summary**
The `.mcp.json` launchers for `power-pages` (playwright), `model-apps` (playwright), `power-automate` (flowagent) and
`process-intelligence` find their own plugin folder by reading `process.env.PLUGIN_ROOT || process.env.CLAUDE_PLUGIN_ROOT`.
Devin (CLI / Desktop) installs these plugins through its Claude-plugin compatibility layout, expands `${CLAUDE_PLUGIN_ROOT}`
when it appears in a server config, but does not set either variable in the server process's environment. The servers
then fail, e.g. `[Power Pages Playwright MCP] PLUGIN_ROOT or CLAUDE_PLUGIN_ROOT must be set`.

**Evidence** (Devin Local, plugin installed with `devin plugins install microsoft/power-platform-skills#plugins/power-pages --local`)
A throwaway plugin whose MCP server wrote its environment to a file recorded:
`{"PLUGIN_ROOT":null,"CLAUDE_PLUGIN_ROOT":null,"expanded":"<path to the installed plugin>"}`,
where `expanded` was the value of an argument written as `"${CLAUDE_PLUGIN_ROOT}"`. Adding a `.devin-plugin/plugin.json`
manifest did not change this (`PLUGIN_ROOT` still null).

**Suggested change**
Pass the placeholder as an argument and prefer it over the environment, e.g.
`"args": ["-e", "const r=process.argv[1]||process.env.PLUGIN_ROOT||process.env.CLAUDE_PLUGIN_ROOT; ...", "${CLAUDE_PLUGIN_ROOT}"]`.
Hosts that set the variable keep working; hosts that only expand the placeholder start working.

**Related:** Devin's docs describe `PLUGIN_ROOT` / `PLUGIN_DATA` being set for stdio servers of "Agent Plugins"; that was not observed here,
so this may also warrant a report to Cognition.
