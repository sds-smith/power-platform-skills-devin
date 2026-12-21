#!/usr/bin/env node
/**
 * Power Platform Skills for Devin — installer
 *
 * Installs Microsoft's Power Platform plugins (https://github.com/microsoft/power-platform-skills)
 * into Devin Desktop / the Devin CLI, on THIS machine only (`devin plugins install --local`).
 *
 * Portions (command resolution, Windows batch-shim handling, plugin-name validation and the
 * opt-in plugin mechanism) are adapted from Microsoft's scripts/install.js, MIT License,
 * Copyright (c) Microsoft Corporation. See LICENSE.
 *
 * Never reads, stores or asks for credentials. It does not change Devin settings or permissions.
 */
"use strict";

const { execFileSync } = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");

// ── Config ────────────────────────────────────────────────────
const UPSTREAM_REPO = "microsoft/power-platform-skills";
const MARKETPLACE_NAME = "power-platform-skills";
const MARKETPLACE_FILES = ["marketplace.json", path.join(".plugin", "marketplace.json"), path.join(".claude-plugin", "marketplace.json")];
const MANIFEST_FILES = [path.join(".devin-plugin", "plugin.json"), path.join(".claude-plugin", "plugin.json"), "plugin.json"];
// Installed only when the flag is passed (same behaviour as upstream's installer).
const OPT_IN_PLUGINS = { dataverse: "--include-dataverse" };

const USAGE = `Usage: node install.js [options]

Installs the Power Platform plugins into Devin, on this machine only.

Options:
  --include-dataverse   Also install the dataverse plugin (maintained in microsoft/Dataverse-skills)
  --ref <ref>           Pin ${UPSTREAM_REPO} to a branch, tag or commit (default: upstream's default branch).
                        Devin has no pin syntax for git sources, so this keeps a local clone at that ref and installs from it.
  --yes, -y             Skip Devin's plugin trust prompt (required when piped from curl: there is no terminal to ask on)
  --reinstall           Remove (with --local) and re-install plugins that are already installed
  --no-install-tools    Never install pac / az for me; only report what is missing
  --dry-run             Do not install tools or plugins (still refreshes the local clone)
  --upstream <git-url>  Use a fork/mirror of ${UPSTREAM_REPO} (implies a local clone, like --ref)
  --data-dir <path>     Where clones live when --ref/--upstream is used (default: per-user data directory)
  -h, --help            Show this help`;

// ── Output ────────────────────────────────────────────────────
const tty = process.stdout.isTTY;
const paint = (code) => (s) => (tty ? `\x1b[${code}m${s}\x1b[0m` : s);
const bold = paint(1), green = paint(32), yellow = paint(33), red = paint(31);

function makeOut(write = (s) => console.log(s)) {
  return {
    raw: write,
    ok: (m) => write(`  ${green("✓")} ${m}`),
    warn: (m) => write(`  ${yellow("!")} ${m}`),
    fail: (m) => write(`  ${red("✗")} ${m}`),
    header: (m) => write(`\n${bold(m)}`),
    info: (m) => write(`  ${m}`),
  };
}

// ── Arguments ─────────────────────────────────────────────────
const SAFE_REF = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,199}$/;

function parseArgs(args) {
  const o = { help: false, includedOptIn: new Set(), ref: null, yes: false, reinstall: false,
    installTools: true, dryRun: false, upstream: null, dataDir: null };
  const optInByFlag = new Map(Object.entries(OPT_IN_PLUGINS).map(([p, f]) => [f, p]));
  const list = [...args];
  const value = (flag, inline) => {
    if (inline !== undefined) return inline;
    const v = list.shift();
    if (v === undefined || v.startsWith("-")) throw new Error(`${flag} needs a value.\n\n${USAGE}`);
    return v;
  };
  while (list.length) {
    const raw = list.shift();
    const eq = raw.startsWith("--") ? raw.indexOf("=") : -1;
    const arg = eq === -1 ? raw : raw.slice(0, eq);
    const inline = eq === -1 ? undefined : raw.slice(eq + 1);
    if (arg === "-h" || arg === "--help") o.help = true;
    else if (arg === "-y" || arg === "--yes") o.yes = true;
    else if (arg === "--reinstall") o.reinstall = true;
    else if (arg === "--no-install-tools") o.installTools = false;
    else if (arg === "--dry-run") o.dryRun = true;
    else if (arg === "--ref") {
      o.ref = value(arg, inline);
      if (!SAFE_REF.test(o.ref) || o.ref.includes("..")) throw new Error(`Invalid --ref '${o.ref}'.`);
    } else if (arg === "--upstream") o.upstream = value(arg, inline);
    else if (arg === "--data-dir") o.dataDir = value(arg, inline);
    else if (optInByFlag.has(arg)) o.includedOptIn.add(optInByFlag.get(arg));
    else throw new Error(`Unknown argument '${raw}'.\n\n${USAGE}`);
  }
  return o;
}

function selectPlugins(names, includedOptIn) {
  const selected = [], skipped = [];
  for (const name of names) {
    if (Object.prototype.hasOwnProperty.call(OPT_IN_PLUGINS, name) && !includedOptIn.has(name)) skipped.push(name);
    else selected.push(name);
  }
  return { selected, skipped };
}

// ── Process helpers (adapted from upstream) ───────────────────
function envValue(name, env = process.env, platform = process.platform) {
  if (platform !== "win32") return env[name];
  const key = Object.keys(env).filter((k) => k.toUpperCase() === name.toUpperCase()).sort()[0];
  return key === undefined ? undefined : env[key];
}

function isFullyQualifiedPath(file) {
  return path.isAbsolute(file) && (process.platform !== "win32" || path.parse(file).root.length > 1);
}

function resolveCommand(cmd) {
  if (typeof cmd !== "string" || /^[a-z0-9-]+$/.exec(cmd)?.[0] !== cmd) throw new Error("Invalid command name");
  const win = process.platform === "win32";
  const dirs = String(envValue("PATH") || "").split(win ? ";" : ":");
  const exts = win
    ? String(envValue("PATHEXT") || ".COM;.EXE;.BAT;.CMD").split(";").map((e) => e.trim().toLowerCase())
      .filter((e) => /^\.(?:com|exe|bat|cmd)$/.test(e))
    : [""];
  for (const entry of dirs) {
    const dir = win ? entry.trim().replace(/^"(.*)"$/, "$1") : entry;
    if (!isFullyQualifiedPath(dir)) continue; // skip relative PATH entries
    for (const ext of exts) {
      const file = path.join(dir, cmd + ext);
      try {
        if (!fs.statSync(file).isFile()) continue;
        if (!win) fs.accessSync(file, fs.constants.X_OK);
        return file;
      } catch (err) {
        if (!["ENOENT", "ENOTDIR", "EACCES", "EPERM"].includes(err.code)) throw err;
      }
    }
  }
  return null;
}

/** Run `cmd` (a bare command name resolved on PATH, or an absolute file). Never throws. */
function run(cmd, args = [], opts = {}) {
  try {
    let file = isFullyQualifiedPath(cmd) ? cmd : resolveCommand(cmd);
    if (!file) throw new Error(`${cmd} was not found on PATH`);
    let argv = args;
    const options = {
      stdio: opts.inherit ? "inherit" : "pipe",
      timeout: opts.timeout || 120_000,
      cwd: opts.cwd,
      shell: false,
      windowsHide: true,
      env: opts.env ? { ...process.env, ...opts.env } : process.env,
    };
    if (process.platform === "win32" && /\.(?:cmd|bat)$/i.test(file)) {
      // Node cannot spawn batch shims directly; cmd.exe re-parses the line, so only inert tokens may pass.
      if (/["%!\u0000-\u001f\u007f]/.test(file)
        || !args.every((a) => typeof a === "string" && /^[A-Za-z0-9_./:@=-]+$/.exec(a)?.[0] === a)) {
        throw new Error(`Cannot safely pass the executable path or arguments to ${cmd}'s Windows batch launcher`);
      }
      const comspec = envValue("ComSpec");
      const systemRoot = envValue("SystemRoot") || "C:\\Windows";
      const shell = comspec && isFullyQualifiedPath(comspec) && path.basename(comspec).toLowerCase() === "cmd.exe"
        ? comspec : path.join(systemRoot, "System32", "cmd.exe");
      argv = ["/d", "/s", "/v:off", "/c", `""${file}" ${args.join(" ")}"`];
      file = shell;
      options.windowsVerbatimArguments = true;
      options.env = { ...options.env, NoDefaultCurrentDirectoryInExePath: "1" };
    }
    const output = execFileSync(file, argv, options);
    return { ok: true, output: output ? output.toString().trim() : "" };
  } catch (err) {
    const text = [err.stderr, err.stdout].map((b) => (b ? b.toString().trim() : "")).filter(Boolean).join("\n");
    return { ok: false, output: text || err.message };
  }
}

const defaultDeps = () => ({
  run,
  fetchText: (url, headers) => httpsGet(url, headers),
  which: (cmd) => resolveCommand(cmd),
  out: makeOut(),
  platform: process.platform,
  env: process.env,
  home: os.homedir(),
  isTTY: Boolean(process.stdin.isTTY),
});

// ── Devin detection ───────────────────────────────────────────
function isExecutableFile(file, platform) {
  try {
    if (!fs.statSync(file).isFile()) return false;
    if (platform !== "win32") fs.accessSync(file, fs.constants.X_OK);
    return true;
  } catch { return false; }
}

/** Documented install locations of the standalone CLI (docs.devin.ai FAQ). */
function devinCliCandidates({ platform, env, home }) {
  if (platform === "win32") {
    const local = envValue("LOCALAPPDATA", env, platform) || path.join(home, "AppData", "Local");
    return [path.join(local, "devin", "bin", "devin.exe")];
  }
  return [path.join(home, ".local", "bin", "devin")];
}

function detectDesktop({ platform, env, home, which }) {
  const hints = [];
  if (which("devin-desktop")) hints.push("devin-desktop on PATH");
  if (platform === "darwin" && fs.existsSync("/Applications/Devin.app")) hints.push("/Applications/Devin.app");
  if (platform !== "win32" && isExecutableFile(path.join(home, ".codeium", "windsurf", "bin", "devin-desktop"), platform)) {
    hints.push("~/.codeium/windsurf/bin/devin-desktop");
  }
  if (platform === "win32") {
    const local = envValue("LOCALAPPDATA", env, platform) || path.join(home, "AppData", "Local");
    if (fs.existsSync(path.join(local, "Programs", "Devin", "Devin.exe"))) hints.push("Devin.exe");
  }
  return hints;
}

function findDevin(d) {
  const onPath = d.which("devin");
  if (onPath) return { file: onPath, onPath: true };
  for (const c of devinCliCandidates(d)) if (isExecutableFile(c, d.platform)) return { file: c, onPath: false };
  return null;
}

function explainDevinMissing(d) {
  const desktop = detectDesktop(d);
  d.out.fail("The `devin` command-line tool was not found.");
  if (desktop.length) {
    d.out.info(`Devin Desktop looks installed (${desktop.join(", ")}), but installing Desktop does not`);
    d.out.info("document putting `devin` on your PATH, and this installer manages plugins through the CLI.");
  } else {
    d.out.info("Devin Desktop was not detected either.");
  }
  d.out.raw("");
  d.out.info("Install the Devin CLI, open a NEW terminal, then run this installer again:");
  if (d.platform === "win32") d.out.info("  Windows: follow https://docs.devin.ai/cli (PowerShell installer)");
  else d.out.info("  curl -fsSL https://cli.devin.ai/install.sh | bash");
  d.out.info("  (also: Homebrew — see https://docs.devin.ai/cli)");
  d.out.info("Then sign in:  devin auth login");
}

// ── Marketplace + sources ─────────────────────────────────────
function isValidPluginName(name) {
  const m = typeof name === "string" && /^[a-z0-9](?:[a-z0-9.-]{0,62}[a-z0-9])?$/.exec(name);
  return Boolean(m && m[0] === name && !name.includes("--") && !name.includes(".."));
}

function parseMarketplaceManifest(raw) {
  const manifest = JSON.parse(raw);
  if (!manifest || typeof manifest !== "object" || Array.isArray(manifest)) throw new Error("marketplace manifest must be an object");
  if (manifest.name !== MARKETPLACE_NAME) {
    throw new Error(`manifest name is '${manifest.name || "(missing)"}', expected '${MARKETPLACE_NAME}'`);
  }
  if (!Array.isArray(manifest.plugins)) throw new Error("marketplace plugins must be an array");
  manifest.plugins.forEach((p, i) => {
    if (!p || typeof p !== "object" || Array.isArray(p) || !isValidPluginName(p.name)) {
      throw new Error(`plugins[${i}].name does not follow Open Plugins name constraints`);
    }
  });
  return manifest;
}

function readMarketplace(repoDir) {
  const errors = [];
  for (const rel of MARKETPLACE_FILES) {
    const file = path.join(repoDir, rel);
    if (!fs.existsSync(file)) continue;
    try { return parseMarketplaceManifest(fs.readFileSync(file, "utf8")); } catch (e) { errors.push(`${rel}: ${e.message}`); }
  }
  throw new Error(`No usable marketplace manifest in the upstream checkout${errors.length ? ` (${errors.join("; ")})` : ""}`);
}

const SAFE_SUBPATH = (p) => typeof p === "string" && p.length > 0 && !path.isAbsolute(p) && !/(^|[\\/])\.\.([\\/]|$)/.test(p) && !p.includes("\0");

/** "owner/repo" or https://github.com/owner/repo(.git) -> { key, url }. Anything else is unsupported. */
function normalizeRepo(url) {
  if (typeof url !== "string") return null;
  let m = /^([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+?)(?:\.git)?$/.exec(url);
  if (!m) m = /^https:\/\/github\.com\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+?)(?:\.git)?\/?$/.exec(url);
  if (!m) return null;
  return { key: `${m[1]}__${m[2]}`, slug: `${m[1]}/${m[2]}`, url: `https://github.com/${m[1]}/${m[2]}.git` };
}

/**
 * Where does a marketplace entry live? Returns { repo: 'upstream' | {key,url}, subdir, ref } or { error }.
 * Unrecognised source shapes are reported, never guessed.
 */
function resolveSource(entry) {
  const s = entry.source;
  if (typeof s === "string") {
    if (!s.startsWith("./") || !SAFE_SUBPATH(s)) return { error: `unsupported source '${s}'` };
    return { repo: "upstream", subdir: s.slice(2) || "." };
  }
  // Two shapes exist upstream: { source: "git-subdir", url, path } (.claude-plugin/marketplace.json)
  // and { source: "github", repo, path } (root marketplace.json, Open Plugins).
  if (s && typeof s === "object" && (s.source === "git-subdir" || s.source === "github")) {
    const where = s.source === "github" ? s.repo : s.url;
    const repo = normalizeRepo(where);
    if (!repo) return { error: `unsupported ${s.source} repository '${where}'` };
    if (!SAFE_SUBPATH(s.path)) return { error: `unsafe git-subdir path '${s.path}'` };
    const ref = s.sha || s.ref || null;
    if (ref !== null && (!SAFE_REF.test(ref) || ref.includes(".."))) return { error: `unsafe ref '${ref}'` };
    return { repo, subdir: s.path, ref };
  }
  return { error: `unsupported source type '${s && s.source ? s.source : typeof s}'` };
}

function insideRoot(root, target) {
  const rel = path.relative(fs.realpathSync(root), fs.realpathSync(target));
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

// ── Local clones ──────────────────────────────────────────────
function defaultDataDir({ platform, env, home }) {
  if (platform === "win32") return path.join(envValue("LOCALAPPDATA", env, platform) || path.join(home, "AppData", "Local"), "power-platform-skills-devin");
  if (platform === "darwin") return path.join(home, "Library", "Application Support", "power-platform-skills-devin");
  return path.join(env.XDG_DATA_HOME && path.isAbsolute(env.XDG_DATA_HOME) ? env.XDG_DATA_HOME : path.join(home, ".local", "share"), "power-platform-skills-devin");
}

/** Make `dir` a checkout of `url` at `ref` (default branch when null). Safe to repeat. Throws on failure. */
function syncRepo(d, { url, ref, dir }) {
  const git = (args, timeout) => {
    const r = d.run("git", ["-C", dir, ...args], { env: { GIT_TERMINAL_PROMPT: "0" }, timeout: timeout || 180_000 });
    if (!r.ok) throw new Error(`git ${args[0]} failed: ${r.output}`);
    return r.output;
  };
  fs.mkdirSync(dir, { recursive: true });
  if (!fs.existsSync(path.join(dir, ".git"))) git(["init", "-q"]);
  const hasOrigin = d.run("git", ["-C", dir, "remote", "get-url", "origin"]).ok;
  git(["remote", hasOrigin ? "set-url" : "add", "origin", url]);
  git(["fetch", "-q", "--depth", "1", "origin", ref || "HEAD"]);
  git(["checkout", "-q", "--detach", "-f", "FETCH_HEAD"]);
  return git(["rev-parse", "HEAD"]); // full hash: git cannot fetch abbreviated ones
}

// ── Prerequisites ─────────────────────────────────────────────
function checkPrerequisites(d, options) {
  const { out } = d;
  const status = { pac: false, az: false, dotnet: false, notes: [] };
  const nodeMajor = Number(process.versions.node.split(".")[0]);
  if (nodeMajor >= 18) out.ok(`Node.js ${process.version}`);
  else { out.warn(`Node.js ${process.version} — the plugins' MCP servers want Node 18+`); status.notes.push("Upgrade Node.js to 18 or later: https://nodejs.org"); }

  if (d.which("git")) out.ok("git");
  else if (options.cloneMode) { out.fail("git not found — needed for --ref / --upstream. Install it from https://git-scm.com and re-run."); status.gitMissing = true; }
  else out.info("git not found (only needed for --ref)");

  // .NET SDK
  if (d.which("dotnet")) {
    const v = d.run("dotnet", ["--version"]);
    out.ok(`.NET SDK ${v.ok ? v.output : "(installed)"}`);
    status.dotnet = true;
  } else {
    out.warn(".NET SDK not found (needed to install pac, and by the canvas-apps plugin)");
    status.notes.push("Install the .NET SDK: https://dotnet.microsoft.com/download");
  }

  // pac
  if (d.which("pac")) { out.ok("Power Platform CLI (pac)"); status.pac = true; }
  else if (!status.dotnet) { out.fail("pac not found, and the .NET SDK is missing so it cannot be installed here. See https://aka.ms/PowerPlatformCLI"); }
  else if (!options.installTools || options.dryRun) { out.warn(`pac not found (${options.dryRun ? "dry run" : "--no-install-tools"}); install: dotnet tool install --global Microsoft.PowerApps.CLI.Tool`); }
  else {
    out.info("Installing pac via dotnet tool...");
    const r = d.run("dotnet", ["tool", "install", "--global", "Microsoft.PowerApps.CLI.Tool"], { timeout: 300_000 });
    if (r.ok || /already installed/i.test(r.output)) {
      out.ok("pac installed");
      status.pac = Boolean(d.which("pac"));
      if (!status.pac) out.warn("pac is installed but not on this terminal's PATH — open a new terminal (dotnet tools live in ~/.dotnet/tools).");
    } else { out.fail(`Could not install pac: ${r.output}`); out.info("Manual steps: https://aka.ms/PowerPlatformCLI"); }
  }

  // az
  if (d.which("az")) { out.ok("Azure CLI (az)"); status.az = true; }
  else {
    out.warn("Azure CLI not found");
    let installed = false;
    const canInstall = options.installTools && !options.dryRun;
    const attempt = (label, cmd, args) => {
      out.info(`Installing Azure CLI via ${label}...`);
      const r = d.run(cmd, args, { timeout: 600_000 });
      if (r.ok) { out.ok("Azure CLI installed (open a new terminal for `az` to be on PATH)"); installed = true; } else out.fail(`${label} failed: ${r.output}`);
    };
    if (canInstall && d.platform === "win32" && d.which("winget")) {
      attempt("winget", "winget", ["install", "-e", "--id", "Microsoft.AzureCLI", "--accept-source-agreements", "--accept-package-agreements"]);
    } else if (canInstall && d.platform === "darwin" && d.which("brew")) {
      attempt("Homebrew", "brew", ["install", "azure-cli"]);
    }
    if (!installed) {
      out.info("Install Azure CLI manually (Linux has no automatic install here, as in upstream):");
      out.info("  Windows  winget install -e --id Microsoft.AzureCLI");
      out.info("  macOS    brew install azure-cli");
      out.info("  Linux    https://aka.ms/InstallAzureCLI");
    }
  }
  return status;
}

// ── Sign-in check (read-only) ─────────────────────────────────
const EMAIL = /[^\s@]+@[^\s@]+\.[^\s@]+/;

/** Parse `pac auth list` text output. */
function parsePacAuthList(output) {
  const profiles = [];
  for (const line of String(output).split(/\r?\n/)) {
    if (!/^\s*\[\d+\]/.test(line)) continue;
    profiles.push({
      index: Number(/\[(\d+)\]/.exec(line)[1]),
      active: /^\s*\[\d+\]\s+\*/.test(line),
      user: (EMAIL.exec(line) || [null])[0],
      url: (/https?:\/\/\S+/.exec(line) || [null])[0],
    });
  }
  return profiles;
}

function sameIdentity(a, b) { return Boolean(a && b) && a.trim().toLowerCase() === b.trim().toLowerCase(); }

function checkSignIn(d, prereq) {
  const { out } = d;
  const result = { pac: { state: "unknown" }, az: { state: "unknown" }, mismatch: false };
  if (prereq.pac) {
    const r = d.run("pac", ["auth", "list"], { timeout: 60_000 });
    const profiles = r.ok ? parsePacAuthList(r.output) : [];
    const active = profiles.find((p) => p.active) || (profiles.length === 1 ? profiles[0] : null);
    if (!r.ok) { result.pac = { state: "error", detail: r.output }; out.warn(`Could not read pac sign-in state: ${r.output.split("\n")[0]}`); }
    else if (!profiles.length) { result.pac = { state: "signed-out" }; out.warn("pac: not signed in (no auth profiles)"); }
    else if (!active) { result.pac = { state: "no-active", profiles }; out.warn("pac: profiles exist but none is selected"); }
    else { result.pac = { state: "signed-in", user: active.user, index: active.index, url: active.url, profiles };
      out.ok(`pac: signed in${active.user ? ` as ${active.user}` : " (no email shown — service principal?)"}`); }
  } else out.info("pac: skipped (not installed)");

  if (prereq.az) {
    const r = d.run("az", ["account", "show", "--query", "user.name", "-o", "tsv"], { timeout: 60_000 });
    if (r.ok && r.output) { result.az = { state: "signed-in", user: r.output.split(/\r?\n/)[0].trim() }; out.ok(`az: signed in as ${result.az.user}`); }
    else { result.az = { state: "signed-out", detail: r.output }; out.warn("az: not signed in"); }
  } else out.info("az: skipped (not installed)");

  if (result.pac.state === "signed-in" && result.az.state === "signed-in" && result.pac.user && result.az.user
    && !sameIdentity(result.pac.user, result.az.user)) {
    result.mismatch = true;
    out.warn(`pac (${result.pac.user}) and az (${result.az.user}) are signed in as DIFFERENT accounts — the plugins expect the same one.`);
  }
  return result;
}

function signInFixes(s) {
  const lines = [];
  if (s.pac.state === "signed-out" || s.pac.state === "no-active") {
    lines.push(s.pac.state === "no-active" ? "pac auth select --index <n>        # pick the profile for your dev environment" : "pac auth create                   # opens your browser; add --deviceCode on a headless box");
  }
  if (s.az.state === "signed-out") lines.push("az login                          # opens your browser; add --use-device-code on a headless box");
  if (s.mismatch) {
    lines.push("# Sign both in as the same account, e.g. keep pac's and redo az:");
    lines.push("az logout && az login             # choose the same account pac uses");
    lines.push("pac auth list                     # check which profile is active; pac auth select --index <n> to change");
  }
  return lines;
}

// ── Reading upstream over HTTPS ───────────────────────────────
const MAX_BODY = 5 * 1024 * 1024;

function httpsGet(url, headers = {}, redirects = 0) {
  return new Promise((resolve, reject) => {
    let u;
    try { u = new URL(url); } catch { return reject(new Error("Invalid URL")); }
    if (u.protocol !== "https:") return reject(new Error("Only HTTPS URLs are allowed"));
    const req = require("https").get(u, { headers: { "User-Agent": "power-platform-skills-devin-installer", ...headers }, timeout: 20_000 }, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        res.resume();
        let next;
        try { next = new URL(res.headers.location, u); } catch { return reject(new Error("Invalid redirect")); }
        if (redirects >= 3 || next.origin !== u.origin || next.protocol !== "https:") return reject(new Error(`Refusing redirect to ${next.origin}`));
        return resolve(httpsGet(next.href, headers, redirects + 1));
      }
      if (res.statusCode !== 200) { res.resume(); return reject(new Error(`HTTP ${res.statusCode} from ${u.href}`)); }
      let size = 0; const chunks = [];
      res.on("data", (c) => { size += c.length; if (size > MAX_BODY) req.destroy(new Error("Response too large")); else chunks.push(c); });
      res.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    });
    req.on("timeout", () => req.destroy(new Error(`Timed out fetching ${u.href}`)));
    req.on("error", reject);
  });
}

const rawUrl = (slug, ref, rel) => `https://raw.githubusercontent.com/${slug}/${ref || "HEAD"}/${rel.replace(/\\/g, "/")}`;

async function fetchMarketplace(d, ref) {
  const errors = [];
  for (const rel of MARKETPLACE_FILES) {
    try { return parseMarketplaceManifest(await d.fetchText(rawUrl(UPSTREAM_REPO, ref, rel))); }
    catch (e) { errors.push(`${rel.replace(/\\/g, "/")}: ${e.message}`); }
  }
  throw new Error(`Could not read upstream's marketplace manifest (${errors.join("; ")})`);
}

/** Text of a file inside a plugin folder, from the clone or from GitHub; null if unavailable. */
async function readPluginFile(d, plan, rel) {
  try {
    if (plan.cloneDir) return fs.readFileSync(path.join(plan.cloneDir, rel), "utf8");
    return await d.fetchText(rawUrl(plan.slug, plan.ref, `${plan.subdir === "." ? "" : plan.subdir + "/"}${rel}`));
  } catch { return null; }
}

async function readPluginName(d, plan) {
  for (const rel of MANIFEST_FILES) {
    const text = await readPluginFile(d, plan, rel);
    if (text === null) continue;
    try { const n = JSON.parse(text).name; if (typeof n === "string" && n) return n; } catch { /* try next */ }
  }
  return null;
}

/**
 * MCP servers whose launcher reads PLUGIN_ROOT / CLAUDE_PLUGIN_ROOT from the environment without being handed
 * ${CLAUDE_PLUGIN_ROOT} as an argument. Devin (observed) expands the placeholder but does not set those variables,
 * so such servers cannot find their own plugin folder.
 */
function envDependentServers(mcpText) {
  let cfg;
  try { cfg = JSON.parse(mcpText); } catch { return []; }
  const servers = cfg && typeof cfg === "object" ? (cfg.mcpServers || cfg) : {};
  const names = [];
  for (const [name, srv] of Object.entries(servers)) {
    if (!srv || typeof srv !== "object" || Array.isArray(srv)) continue;
    const text = JSON.stringify([srv.command, srv.args]);
    if (/process\.env\.(?:CLAUDE_)?PLUGIN_ROOT/.test(text) && !/\$\{(?:CLAUDE_)?PLUGIN_ROOT\}/.test(text)) names.push(name);
  }
  return names;
}

// ── Plugin installation ───────────────────────────────────────
function listedPlugins(output) {
  // `devin plugins list` has no documented machine-readable form; match names as whole tokens.
  return (name) => new RegExp(`(^|[^A-Za-z0-9._-])${name.replace(/[.]/g, "\\.")}([^A-Za-z0-9._-]|$)`, "m").test(output);
}

/** 'sha' (full 40-hex, a real pin), 'short-sha' (git cannot fetch it), or 'name' (branch/tag: may move). */
function classifyRef(ref) {
  if (/^[0-9a-f]{40}$/i.test(ref)) return "sha";
  if (/^[0-9a-f]{7,39}$/i.test(ref)) return "short-sha";
  return "name";
}

/** Upstream's newest commit, for telling the user what they can pin to later. Null when GitHub's API is unavailable. */
async function latestUpstreamCommit(d) {
  try {
    const text = (await d.fetchText(`https://api.github.com/repos/${UPSTREAM_REPO}/commits/HEAD`, { Accept: "application/vnd.github.sha" })).trim();
    return /^[0-9a-f]{40}$/.test(text) ? text : null;
  } catch { return null; }
}

const IN_PLACE_UPDATE_REFUSED = /could not be read; the installed version is kept/i;

/** What we hand to `devin plugins install --local`: a clone folder (pinned mode) or `owner/repo#path`. */
/**
 * Does the Source line from `devin plugins info` match how this run would install the plugin?
 * Devin treats a GitHub install and a folder install of the same plugin as different entries, so installing one
 * over the other adds a duplicate. Returns null when the line is not understood (then nothing is removed).
 */
function sourceMatches(infoOutput, p) {
  const m = /^\s*Source\s+(\S.*?)\s*$/m.exec(infoOutput);
  if (!m) return null;
  const src = m[1];
  const gitLike = /^https?:\/\//i.test(src) || src.includes("#");
  if (p.cloneDir) return !gitLike; // pinned run: only a GitHub-sourced entry is known to be a different source
  return src.endsWith(`${p.slug}${p.subdir === "." ? "" : "#" + p.subdir}`);
}

const installSource = (p) => p.cloneDir || `${p.slug}${p.subdir === "." ? "" : "#" + p.subdir}`;

function installPlugins(d, devinFile, plans, options, report) {
  const { out } = d;
  const devin = (args, opts) => d.run(devinFile, args, { timeout: 300_000, ...opts });
  const before = devin(["plugins", "list"]);
  if (!before.ok) {
    out.fail(`\`devin plugins list\` failed: ${before.output.split("\n")[0]}`);
    out.info("Managing plugins requires being signed in to Devin:  devin auth login");
    for (const p of plans) report.failed.push({ name: p.name, why: "could not query Devin (see above)" });
    return;
  }
  const isListed = listedPlugins(before.output);
  const interactive = d.isTTY && !options.yes;

  for (const p of plans) {
    if (p.error) { out.fail(`${p.name}: ${p.error}`); report.failed.push({ name: p.name, why: p.error }); continue; }
    const listed = isListed(p.devinName);
    if (options.dryRun) { out.info(`[dry run] would ${listed ? "update" : "install"} ${p.name} from ${installSource(p)}`); report.skipped.push({ name: p.name, why: "dry run" }); continue; }
    const installArgs = ["plugins", "install", "--local", installSource(p), ...(options.yes ? ["--yes"] : [])];
    const first = (text) => text.split("\n")[0];
    // Remove only ever touches this machine's install (--local). If that is refused, the plugin is account-wide.
    const removeLocal = () => {
      const rm = devin(["plugins", "remove", p.devinName, "--local"]);
      if (rm.ok) return true;
      // Devin refuses a bare name when several installed plugins share it (e.g. one from git, one from a local folder).
      const amb = /ambiguous[^\n]*re-run with one of:\s*([^\n]+)/i.exec(rm.output);
      if (amb) {
        const ids = amb[1].split(",").map((x) => x.trim()).filter(Boolean);
        out.warn(`${p.name}: ${ids.length} installs share this name (${ids.join(", ")}); removing each from this machine so one fresh copy remains`);
        let allOk = true;
        for (const id of ids) {
          const r2 = devin(["plugins", "remove", id, "--local"]);
          if (!r2.ok) { allOk = false; out.fail(`${p.name}: could not remove ${id} with --local: ${first(r2.output)}`); }
        }
        if (allOk) return true;
        out.info(`Check \`devin plugins list\`; an entry that --local cannot remove is synced to your account (remove it with: devin plugins remove <name>), then re-run.`);
        report.failed.push({ name: p.name, why: "could not remove every existing install with --local" });
        return false;
      }
      out.fail(`${p.name}: could not remove the existing install with --local: ${first(rm.output)}`);
      out.info("This usually means it was installed WITHOUT --local, so it is synced to your Devin account and cloud sessions.");
      out.info(`Remove it with:  devin plugins remove ${p.devinName}   then re-run this installer.`);
      report.failed.push({ name: p.name, why: "existing install is not local-only" });
      return false;
    };
    let removed = false;
    if (listed && options.reinstall) { if (!removeLocal()) continue; removed = true; }

    // An existing entry from a different source (GitHub vs pinned folder) would become a duplicate: replace it instead.
    let switched = false;
    if (listed && !options.reinstall) {
      const info = devin(["plugins", "info", p.devinName]);
      const dup = !info.ok && /ambiguous/i.test(info.output);
      if (dup || (info.ok && sourceMatches(info.output, p) === false)) {
        out.warn(`${p.name}: the existing install ${dup ? "has several entries" : "came from a different source"} than this run (${installSource(p)}); replacing it so there is no duplicate`);
        if (!removeLocal()) continue;
        removed = true; switched = true;
      }
    }
    const updating = listed && !options.reinstall && !switched;
    out.info(`${updating ? "Updating" : "Installing"} ${p.name}...`);
    // Re-installing over an existing install was observed to leave a single entry, so a re-run is also the update path.
    let r = devin(installArgs, { inherit: interactive });
    // Observed on Devin 3000.17.21: installing canvas-apps over an existing install fails with
    // "the hooks ... could not be read; the installed version is kept", while a fresh install works.
    if (!r.ok && updating && IN_PLACE_UPDATE_REFUSED.test(r.output)) {
      out.warn(`${p.name}: Devin could not update it in place (${first(r.output)})`);
      out.info("Removing this machine's copy and installing it fresh...");
      if (!removeLocal()) continue;
      removed = true;
      r = devin(installArgs, { inherit: interactive });
    }
    if (r.ok) {
      out.ok(`${p.name} ${updating ? "updated" : "installed"} (this machine only)`);
      (switched ? report.switched : updating ? report.updated : report.installed).push(p.name);
    } else if (removed) {
      out.fail(`${p.name} was removed and could not be installed again: ${first(r.output)}`);
      out.info(`It is currently NOT installed. Retry with:  devin plugins install --local ${installSource(p)} --yes`);
      report.failed.push({ name: p.name, why: `removed, then re-install failed: ${first(r.output)}` });
    } else { out.fail(`${p.name}: ${first(r.output)}`); report.failed.push({ name: p.name, why: first(r.output) }); }
  }

  if (options.dryRun) return;
  const after = devin(["plugins", "list"]);
  if (after.ok) {
    const seen = listedPlugins(after.output);
    const missing = plans.filter((p) => !p.error && !report.failed.some((f) => f.name === p.name) && !seen(p.devinName)).map((p) => p.name);
    if (missing.length) { out.warn(`Not visible in \`devin plugins list\` afterwards: ${missing.join(", ")}`); report.unverified.push(...missing); }
    else out.ok("Verified with `devin plugins list`");
  }
}

// ── Main ──────────────────────────────────────────────────────
async function main(argv = process.argv.slice(2), deps = {}) {
  const d = { ...defaultDeps(), ...deps };
  const { out } = d;
  const options = parseArgs(argv);
  if (options.help) { out.raw(USAGE); return 0; }
  options.cloneMode = Boolean(options.ref || options.upstream);

  out.raw("");
  out.raw(bold("Power Platform Skills for Devin — installer"));
  out.raw("───────────────────────────────────────────");

  out.header("Devin");
  const devin = findDevin(d);
  if (!devin) { explainDevinMissing(d); return 1; }
  const ver = d.run(devin.file, ["--version"]);
  out.ok(`Devin CLI ${ver.ok ? ver.output : ""} (${devin.file})`);
  if (!devin.onPath) out.warn("It is not on your PATH — add its folder to PATH to use `devin` in a terminal.");
  if (!options.yes && !d.isTTY) {
    out.fail("No terminal to show Devin's plugin trust prompt on (piped input).");
    out.info("Re-run with --yes to accept it. These plugins run code on your machine (MCP servers, hooks), so read what you install.");
    return 1;
  }

  out.header("Prerequisites");
  const prereq = checkPrerequisites(d, options);
  if (prereq.gitMissing) return 1;

  if (options.ref) {
    const kind = classifyRef(options.ref);
    if (kind === "name") out.warn(`--ref ${options.ref} is a branch or tag name. It pins only while that name keeps pointing at the same commit; use a full commit hash to freeze a version.`);
    else if (kind === "short-sha") out.warn(`--ref ${options.ref} looks like an abbreviated hash. git can only fetch full 40-character hashes, so this will probably fail.`);
  }

  out.header("Reading upstream");
  const dataDir = options.dataDir ? path.resolve(options.dataDir) : defaultDataDir(d);
  const upstreamUrl = options.upstream || `https://github.com/${UPSTREAM_REPO}.git`;
  const synced = new Map(); // `${key}@${ref}` -> { dir, rev }
  const sync = (key, url, ref) => {
    const id = `${key}@${ref || "default"}`;
    if (!synced.has(id)) { const dir = path.join(dataDir, "repos", key); synced.set(id, { dir, rev: syncRepo(d, { url, ref, dir }) }); }
    return synced.get(id);
  };

  let upstream = null, manifest, commit = null;
  try {
    if (options.cloneMode) {
      upstream = sync("microsoft__power-platform-skills", upstreamUrl, options.ref);
      manifest = readMarketplace(upstream.dir);
      commit = upstream.rev;
      out.ok(`${UPSTREAM_REPO} @ ${options.ref || "default branch"} (${commit.slice(0, 12)}) — local clone, installed from folder`);
    } else {
      manifest = await fetchMarketplace(d, null);
      commit = await latestUpstreamCommit(d);
      out.ok(`${UPSTREAM_REPO} (default branch${commit ? `, latest commit ${commit.slice(0, 12)}` : ""}) — installed straight from GitHub`);
    }
  } catch (e) { out.fail(e.message); return 1; }

  const { selected, skipped } = selectPlugins(manifest.plugins.map((p) => p.name), options.includedOptIn);
  for (const p of skipped) out.info(`Skipping ${p} (pass ${OPT_IN_PLUGINS[p]} to install it)`);
  for (const p of options.includedOptIn) if (!selected.includes(p)) out.warn(`${OPT_IN_PLUGINS[p]} was passed, but ${p} is not in the marketplace`);

  const plans = [];
  const mcpWarnings = [];
  for (const name of selected) {
    const entry = manifest.plugins.find((p) => p.name === name);
    const src = resolveSource(entry);
    if (src.error) { plans.push({ name, error: src.error }); continue; }
    const plan = { name, subdir: src.subdir, slug: src.repo === "upstream" ? UPSTREAM_REPO : src.repo.slug, ref: src.ref || null };
    try {
      // Pinned (or manifest-pinned) plugins are installed from a clone at that ref; everything else straight from GitHub.
      if (src.repo === "upstream" ? options.cloneMode : Boolean(src.ref)) {
        const checkout = src.repo === "upstream" ? upstream : sync(src.repo.key, src.repo.url, src.ref);
        const dir = path.resolve(checkout.dir, src.subdir);
        if (!fs.existsSync(dir) || !insideRoot(checkout.dir, dir)) { plans.push({ name, error: `plugin folder '${src.subdir}' not found in checkout` }); continue; }
        plan.cloneDir = dir;
      }
      plan.devinName = (await readPluginName(d, plan)) || name;
      const mcp = await readPluginFile(d, plan, ".mcp.json");
      if (mcp) { const bad = envDependentServers(mcp); if (bad.length) mcpWarnings.push({ plugin: name, servers: bad }); }
      plans.push(plan);
    } catch (e) { plans.push({ name, error: e.message }); }
  }
  out.info(`Plugins: ${plans.map((p) => p.name).join(", ") || "(none)"}`);

  const report = { installed: [], updated: [], switched: [], skipped: skipped.map((name) => ({ name, why: `opt-in (${OPT_IN_PLUGINS[name]})` })), failed: [], unverified: [], mcpWarnings, commit };
  out.header("Installing into Devin (this machine only)");
  installPlugins(d, devin.file, plans, options, report);

  out.header("Sign-in check (read-only)");
  const signIn = checkSignIn(d, prereq);

  printSummary(d, { options, report, prereq, signIn, devin });
  return report.failed.length ? 1 : 0;
}

function printSummary(d, { options, report, prereq, signIn }) {
  const { out } = d;
  out.header("Summary");
  if (report.installed.length) out.ok(`Installed: ${report.installed.join(", ")}`);
  if (report.updated.length) out.ok(`Updated (re-installed from upstream): ${report.updated.join(", ")}`);
  if (report.switched.length) out.ok(`Switched source (old entry replaced): ${report.switched.join(", ")}`);
  for (const s of report.skipped) out.info(`Skipped: ${s.name} — ${s.why}`);
  for (const f of report.failed) out.fail(`Failed: ${f.name} — ${f.why}`);
  if (report.unverified.length) out.warn(`Unverified: ${report.unverified.join(", ")}`);

  const failedNames = new Set(report.failed.map((f) => f.name));
  const mcp = report.mcpWarnings.filter((w) => !failedNames.has(w.plugin));
  if (mcp.length) {
    out.header("Known issue: some MCP servers won't start in Devin");
    out.info("These plugins' MCP launchers read PLUGIN_ROOT / CLAUDE_PLUGIN_ROOT from the environment. Devin does not set them");
    out.info("(it only expands ${CLAUDE_PLUGIN_ROOT} written in a config), so these servers will show a connection error:");
    for (const w of mcp) out.info(`  • ${w.plugin}: ${w.servers.join(", ")}`);
    out.info("Their skills still load. The fix has to come from upstream (pass ${CLAUDE_PLUGIN_ROOT} as an argument) or from Devin.");
  }

  const todo = [];
  if (!prereq.pac) todo.push("Install the Power Platform CLI: https://aka.ms/PowerPlatformCLI");
  if (!prereq.az) todo.push("Install the Azure CLI: https://aka.ms/InstallAzureCLI");
  todo.push(...prereq.notes);
  const fixes = signInFixes(signIn);
  if (fixes.length) { todo.push("Sign in (this installer never does it for you):"); fixes.forEach((f) => todo.push(`    ${f}`)); }
  todo.push("Start a NEW Devin session (or restart Devin Desktop), then check Customize → Plugins.");
  todo.push("If sign-in fails inside Devin, check Devin's sandbox / permission settings: they may block the");
  todo.push("    credential caches (~/.azure, pac's auth cache) or Microsoft sign-in endpoints (login.microsoftonline.com, *.dynamics.com).");
  todo.push("    This installer did not change any Devin setting.");

  out.header("Still needs you");
  todo.forEach((t) => out.info(t.startsWith("    ") ? t : `• ${t}`));

  out.header("Good to know");
  out.info("• Installed on this machine only: not synced to your Devin account, not in cloud sessions (they can't run local MCP servers / pac / az).");
  out.info("• Use a developer environment, not production: these skills can create, change and delete Power Platform resources.");
  out.info(`• Update later by re-running this installer${options.ref ? ` (pinned to ${options.ref})` : " (tracks upstream's default branch)"}.`);
  if (report.commit && !options.ref) {
    out.info(`• Upstream's latest commit when this ran: ${report.commit} (Devin fetches at install time, so it may differ if upstream moved just then).`);
    out.info(`  To freeze a version later: node install.js --yes --ref ${report.commit}`);
  }
  out.raw("");
}

if (require.main === module || module.id === "[stdin]") {
  main().then((code) => { process.exitCode = code; }, (err) => {
    console.log(`  ${red("✗")} ${err.message}`);
    process.exitCode = 1;
  });
}

module.exports = {
  parseArgs, selectPlugins, isValidPluginName, parseMarketplaceManifest, readMarketplace, resolveSource,
  normalizeRepo, parsePacAuthList, sameIdentity, signInFixes, checkSignIn, findDevin, devinCliCandidates,
  defaultDataDir, syncRepo, listedPlugins, resolveCommand, run, main, makeOut, OPT_IN_PLUGINS,
  envDependentServers, fetchMarketplace, rawUrl, installSource, classifyRef, latestUpstreamCommit,
};
