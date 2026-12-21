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

Needs Node 18+ and the Devin CLI signed in (`devin auth login`). git is only needed for `--ref`. `--yes` accepts Devin's plugin trust prompt,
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
4. **Is safe to re-run.** Re-running installs each plugin again with `--local`, which Devin applies over the existing install
   (one entry, no duplicate). The summary lists those as "updated". Devin counts a GitHub install and a folder install
   of the same plugin as different entries, so installing one over the other would add a duplicate. When a run's source
   differs from the existing entry (for example `--ref` after a normal run, or back), the installer removes the old entry
   with `--local` first and lists the plugin as "switched source".
5. **Checks sign-in, read-only.** Reports whether `pac` and `az` are signed in, warns if they are different accounts,
   and prints the exact fix commands. It never signs in for you.
6. **Warns about MCP servers that can't start** (see Known limitations), then prints a summary: installed / updated / skipped / failed,
   what still needs you, and a reminder to use a developer environment.

### How "local only" works

`devin plugins install` normally records the plugin in your Devin account so it follows you to other machines and
cloud sessions. These plugins can't work there (local MCP servers, your `pac`/`az` sign-ins), so every install passes `--local`:

```sh
devin plugins install --local microsoft/power-platform-skills#plugins/pcf --yes
```

`owner/repo#path` is Devin's shorthand for a GitHub repo plus a plugin folder inside it, so the plugins come straight from
Microsoft's repo; nothing is copied or maintained here. The manifest listing the plugins is read from GitHub each run.

**Pinning.** Devin's CLI has no way to pin a git source to a ref. With `--ref <ref>` (or `--upstream`), the installer keeps a clone of
the repo at that ref in a per-user folder and installs from that folder instead (Linux `${XDG_DATA_HOME:-~/.local/share}/power-platform-skills-devin`,
macOS `~/Library/Application Support/power-platform-skills-devin`, Windows `%LOCALAPPDATA%\power-platform-skills-devin`).
A later run without `--ref` goes back to installing straight from GitHub.

**Upstream has no release tags**, so a pin is a commit. Use the **full 40-character hash**: git cannot fetch abbreviated ones, and a branch
name (`main`) only pins until the branch moves (the installer warns about both). Every normal run prints upstream's latest commit and the
command to freeze it:

```sh
node install.js --yes --ref <full-commit-hash>
# or look one up yourself:
git ls-remote https://github.com/microsoft/power-platform-skills HEAD
```

The printed hash is upstream's newest commit when the installer ran. Devin fetches its own copy at install time, so in the rare case upstream
changed in between, they can differ. If that matters, install with `--ref`.

## Flags

| Flag | Meaning |
|---|---|
| `--include-dataverse` | Also install `dataverse` (from `microsoft/Dataverse-skills`) |
| `--ref <commit>` | Pin `microsoft/power-platform-skills` to a full commit hash via a local clone (needs git). Default: upstream's default branch. |
| `--yes`, `-y` | Accept Devin's trust prompt (required when piped) |
| `--reinstall` | Remove (`--local`) then re-install plugins that are already installed. Also detects plugins that were installed account-wide. |
| `--no-install-tools` | Don't install `pac`/`az`; only report |
| `--dry-run` | Don't install tools or plugins (the local clone is still refreshed) |
| `--upstream <git-url>` | Use a fork/mirror of the upstream repo (implies a local clone, like `--ref`) |
| `--data-dir <path>` | Where clones are kept when `--ref`/`--upstream` is used |

Exit code is 1 if any plugin failed or Devin was not found.

## Relationship to upstream

The plugins, skills and marketplace manifest belong to Microsoft ([microsoft/power-platform-skills](https://github.com/microsoft/power-platform-skills), MIT).
Upstream's own installer supports Claude Code and GitHub Copilot CLI; this one only targets Devin. Parts of `install.js`
(command resolution, Windows batch handling, plugin-name validation, the opt-in mechanism) are adapted from upstream's
`scripts/install.js` under its MIT license; the notice is in [LICENSE](LICENSE). Not affiliated with or endorsed by Microsoft or Cognition.

## Side effects, stated plainly

It installs plugins into Devin and may install `pac`/`az`. It writes to the data folder above only when you use `--ref`/`--upstream`. It does **not** change
Devin settings, permissions or sandbox configuration, and never handles, stores or asks for credentials.

## Troubleshooting

- **"devin not found"** – install the CLI (see the message), open a *new* terminal. Desktop's `devin-desktop` shell command is a different binary.
- **`devin plugins list` fails** – run `devin auth login`. Enterprise admins can also disable CLI plugins.
- **"existing install is not local-only"** – the plugin was installed earlier without `--local` (e.g. from Devin's UI), so it syncs to your
  account. `devin plugins remove <name>`, then re-run.
- **An MCP server shows a connection error** – see the first limitation above; `devin mcp list` shows what Devin launches.
- **"could not be read; the installed version is kept"** – see the limitation above; the installer retries with remove + fresh install by itself.
- **Plugins not in Customize → Plugins** – start a new session / restart Desktop (manifest changes apply to the next session).
- **`pac`/`az` can't sign in or can't see their tokens from inside Devin** – check Devin's sandbox / permission settings. They may block
  the credential caches (`~/.azure`, pac's auth cache) or `login.microsoftonline.com` / `*.dynamics.com`. Sign in from a normal terminal first.
- **Different accounts in `pac` and `az`** – sign both in as the same user (`az login`, `pac auth create`, `pac auth select --index <n>`).
- **Headless machine** – `az login --use-device-code`, `pac auth create --deviceCode`.

## Known limitations

- **Local only.** No cloud sessions, by design.
- **Four plugins' MCP servers don't start in Devin** (confirmed by test on a real install, December 2026):
  `power-pages` and `model-apps` (`playwright`), `power-automate` (`flowagent`) and `process-intelligence`.
  Their launchers read `PLUGIN_ROOT` / `CLAUDE_PLUGIN_ROOT` from the process environment. Devin expands `${CLAUDE_PLUGIN_ROOT}` written in
  a server config but did not set either variable for these servers (also not with a `.devin-plugin/plugin.json` manifest, despite its docs).
  The skills still load; the installer lists the affected servers each run. The fix belongs upstream (pass `"${CLAUDE_PLUGIN_ROOT}"` as an argument) or in Devin.
  See [docs/upstream-issue.md](docs/upstream-issue.md). The installer does not work around this: that would mean editing upstream's files or your Devin configuration.
- **Devin can refuse to update some plugins in place.** On Devin CLI 3000.17.21, re-installing `canvas-apps` over an existing install fails with
  `the hooks of '…' could not be read; the installed version is kept`, while a fresh install works (also from a local folder).
  `canvas-apps` is the only plugin that ships a non-empty root `hooks.json` (Copilot format) next to `hooks/hooks.json` (Claude format);
  whether that is the cause is not confirmed. The installer handles it: it removes the plugin with `--local` (never the account-wide copy)
  and installs it fresh, and if that second install fails it says the plugin is now missing and prints the command to retry.
  See [docs/devin-issue.md](docs/devin-issue.md).
- **Not verified on a real Devin:** the `--ref` clone path, and what `--reinstall` does for a plugin that was installed account-wide.
  Verified by hand: `--local` installs from a folder and from `owner/repo#path` appear in Devin Local and not in cloud sessions, and installing over an existing install leaves one entry.
- `devin plugins list` has no documented machine-readable output, so verification is text matching.
- `dataverse` is not pinned by `--ref` (it lives in another repo) unless upstream's manifest names a ref for it.
- Linux: `az` must be installed manually. `pac` is not auto-updated (unlike upstream's installer).
- The Power Platform Tools VS Code extension does not replace `pac`/`az` here: its `pac` is only on PATH inside its own terminal, and it doesn't sign in `az`.
- Skills that use Claude-only features may behave differently in Devin.

## Development

```sh
npm test                    # unit + integration tests (stand-in devin and GitHub, local git upstream)
node test/upstream-check.js # run against real upstream main (network)
```

CI runs the tests on Linux/macOS/Windows, and `upstream-check` runs daily against upstream `main`, opening an issue if it breaks.
