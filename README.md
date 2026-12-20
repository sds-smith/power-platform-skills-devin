# Power Platform Skills for Devin

One command that installs Microsoft's [Power Platform skills](https://github.com/microsoft/power-platform-skills)
(Power Pages, model-driven apps, PCF, canvas apps, Power Automate, …) into **Devin Desktop / the Devin CLI**,
**on your machine only**.

This is not a fork. The plugins stay in Microsoft's repo; the installer reads upstream's marketplace manifest each
time it runs, so new upstream plugins and fixes are picked up by re-running it.

## Install

macOS / Linux:

```sh
curl -fsSL https://raw.githubusercontent.com/sds-smith/power-platform-skills-devin/main/install.js | node - --yes
```

Windows (PowerShell):

```powershell
irm https://raw.githubusercontent.com/sds-smith/power-platform-skills-devin/main/install.js | node - --yes
```

Needs Node 18+, git and the Devin CLI signed in (`devin auth login`). `--yes` accepts Devin's plugin trust prompt,
which cannot be shown when the script is piped. These plugins run code on your machine (MCP servers, hooks), so read
what you install. Prefer to look first? Download `install.js`, read it, and run `node install.js` (you then get Devin's own prompt).

## What it does

1. **Finds Devin.** Looks for `devin` on PATH, then the documented install folders (`~/.local/bin`, `%LOCALAPPDATA%\devin\bin`).
   If it isn't there it stops and tells you how to install the CLI. Devin's docs do not say that installing Desktop puts `devin` on PATH,
   so this installer does not assume it.
2. **Checks prerequisites:** Node, git, .NET SDK, Power Platform CLI (`pac`), Azure CLI (`az`). Like upstream it installs `pac`
   (`dotnet tool install --global Microsoft.PowerApps.CLI.Tool`) and, on Windows (winget) / macOS (Homebrew), `az`. Anything else gets manual steps.
   Skip tool installs with `--no-install-tools`.
3. **Installs every plugin in upstream's manifest**, read at run time. `dataverse` is opt-in (`--include-dataverse`), as upstream.
4. **Is safe to re-run.** Installed plugins are linked to the local checkout, so a re-run refreshes their content;
   it reports "already installed" rather than failing or duplicating.
5. **Checks sign-in, read-only.** Reports whether `pac` and `az` are signed in, warns if they are different accounts,
   and prints the exact fix commands. It never signs in for you.
6. **Prints a summary:** installed / skipped / failed, what still needs you, and a reminder to use a developer environment.

### How "local only" works

`devin plugins install` normally records the plugin in your Devin account so it follows you to other machines and
cloud sessions. These plugins can't work there (local MCP servers, your `pac`/`az` sign-ins), so the installer keeps its
own clones of the upstream repos in a per-user data folder and installs from them with `devin plugins install --local <folder>`.
Updating = `git fetch` + re-run.

| OS | Clones live in |
|---|---|
| Linux | `${XDG_DATA_HOME:-~/.local/share}/power-platform-skills-devin` |
| macOS | `~/Library/Application Support/power-platform-skills-devin` |
| Windows | `%LOCALAPPDATA%\power-platform-skills-devin` |

## Flags

| Flag | Meaning |
|---|---|
| `--include-dataverse` | Also install `dataverse` (from `microsoft/Dataverse-skills`) |
| `--ref <ref>` | Pin `microsoft/power-platform-skills` to a branch, tag or commit. Default: upstream's default branch. Re-running without it moves back to tracking. |
| `--yes`, `-y` | Accept Devin's trust prompt (required when piped) |
| `--reinstall` | Remove and re-install plugins that are already installed |
| `--no-install-tools` | Don't install `pac`/`az`; only report |
| `--dry-run` | Don't install tools or plugins (the local clone is still refreshed) |
| `--upstream <url>` | Use a fork/mirror of the upstream repo |
| `--data-dir <path>` | Where clones are kept |

Exit code is 1 if any plugin failed or Devin was not found.

## Relationship to upstream

The plugins, skills and marketplace manifest belong to Microsoft ([microsoft/power-platform-skills](https://github.com/microsoft/power-platform-skills), MIT).
Upstream's own installer supports Claude Code and GitHub Copilot CLI; this one only targets Devin. Parts of `install.js`
(command resolution, Windows batch handling, plugin-name validation, the opt-in mechanism) are adapted from upstream's
`scripts/install.js` under its MIT license; the notice is in [LICENSE](LICENSE). Not affiliated with or endorsed by Microsoft or Cognition.

## Side effects, stated plainly

It installs plugins into Devin, may install `pac`/`az`, and writes clones to the data folder above. It does **not** change
Devin settings, permissions or sandbox configuration, and never handles, stores or asks for credentials.

## Troubleshooting

- **"devin not found"** – install the CLI (see the message), open a *new* terminal. Desktop's `devin-desktop` shell command is a different binary.
- **`devin plugins list` fails** – run `devin auth login`. Enterprise admins can also disable CLI plugins.
- **"existing install is not local-only"** – the plugin was installed earlier without `--local` (e.g. from Devin's UI), so it syncs to your
  account. `devin plugins remove <name>`, then re-run.
- **Plugins not in Customize → Plugins** – start a new session / restart Desktop (manifest changes apply to the next session).
- **`pac`/`az` can't sign in or can't see their tokens from inside Devin** – check Devin's sandbox / permission settings. They may block
  the credential caches (`~/.azure`, pac's auth cache) or `login.microsoftonline.com` / `*.dynamics.com`. Sign in from a normal terminal first.
- **Different accounts in `pac` and `az`** – sign both in as the same user (`az login`, `pac auth create`, `pac auth select --index <n>`).
- **Headless machine** – `az login --use-device-code`, `pac auth create --deviceCode`.

## Known limitations

- **Local only.** No cloud sessions, by design.
- **Unverified against a real Devin** (written from Devin's docs; tests use a stand-in `devin`): that `--local` installs show up in Desktop's
  Customize → Plugins; what re-running `install` does for an installed plugin (so the installer avoids it); and whether Devin sets
  `PLUGIN_ROOT`/`CLAUDE_PLUGIN_ROOT` in the environment of MCP servers. Several upstream launchers (power-pages, model-apps,
  power-automate, process-intelligence) read it from the environment, while Devin's docs only promise `${CLAUDE_PLUGIN_ROOT}` expansion inside server configs.
  If those MCP servers fail to start, that is the first thing to check.
- Devin's trust prompt is skipped by `--yes`; `devin plugins list` has no documented machine-readable output, so verification is text matching.
- `--ref` pins only the main upstream repo; `dataverse` follows its own repo's default branch (unless upstream's manifest names a ref).
- Linux: `az` must be installed manually. `pac` is not auto-updated (unlike upstream's installer).
- Skills that use Claude-only features may behave differently in Devin.

## Development

```sh
npm test                    # unit + integration tests (stand-in devin, local git upstream)
node test/upstream-check.js # run against real upstream main (network)
```

CI runs the tests on Linux/macOS/Windows, and `upstream-check` runs daily against upstream `main`, opening an issue if it breaks.
