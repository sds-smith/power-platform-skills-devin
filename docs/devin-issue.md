# Draft note for Cognition (not sent — for the maintainer of this repo to review and send)

**Title:** `devin plugins install` over an existing install fails with "hooks … could not be read" for a plugin that installs fresh

**Version:** devin 3000.17.21 (9dee895f488d)

**What happens**
1. `devin plugins install --local microsoft/power-platform-skills#plugins/canvas-apps --yes` on a machine where `canvas-apps` is already installed:
   `Error: the hooks of 'https://github.com/microsoft/power-platform-skills/plugins/canvas-apps' could not be read; the installed version is kept`
2. `devin plugins remove canvas-apps --local`, then the same install command: succeeds, and lists the hook
   `on user_prompt: dotnet run --file "${CLAUDE_PLUGIN_ROOT}/hooks/inject-sync-reminder.cs"`.
3. Installing from a local clone of the same folder over that fresh install also succeeds.

The same plugin installed fresh earlier in the same session and read its hooks fine, so this depends on an existing install being present.

**Possibly relevant:** the plugin has a root `hooks.json` in GitHub Copilot's format (`"version": 1`, event `userPromptTransformed`, `${PLUGIN_ROOT}`)
and a `hooks/hooks.json` in Claude's format (event `UserPromptSubmit`, `${CLAUDE_PLUGIN_ROOT}`). Devin's docs list both as default hook locations and
say plugin hooks are "best effort and fail open"; here the update fails hard. Other plugins in the same repo, which only have `hooks/hooks.json`, update in place without error.
The error message's URL is also missing the `#` before the plugin path.

**Also reported separately:** MCP servers of Claude-layout plugins do not get `PLUGIN_ROOT` / `CLAUDE_PLUGIN_ROOT` in their environment (see docs/upstream-issue.md).
