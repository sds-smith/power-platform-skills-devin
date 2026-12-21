"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { execFileSync } = require("child_process");
const inst = require("../install.js");

const win = process.platform === "win32";

// ── Pure functions ────────────────────────────────────────────
test("parseArgs: defaults and flags", () => {
  const d = inst.parseArgs([]);
  assert.equal(d.yes, false); assert.equal(d.installTools, true); assert.equal(d.ref, null);
  const o = inst.parseArgs(["--include-dataverse", "--ref", "v1.2", "-y", "--reinstall", "--no-install-tools", "--dry-run", "--data-dir=/x"]);
  assert.ok(o.includedOptIn.has("dataverse")); assert.equal(o.ref, "v1.2"); assert.equal(o.yes, true);
  assert.equal(o.reinstall, true); assert.equal(o.installTools, false); assert.equal(o.dryRun, true); assert.equal(o.dataDir, "/x");
});

test("parseArgs: rejects unknown flags, missing values and unsafe refs", () => {
  assert.throws(() => inst.parseArgs(["--include-dataverze"]), /Unknown argument/);
  assert.throws(() => inst.parseArgs(["--ref"]), /needs a value/);
  assert.throws(() => inst.parseArgs(["--ref", "--yes"]), /needs a value/);
  assert.throws(() => inst.parseArgs(["--ref", "a..b"]), /Invalid --ref/);
  assert.throws(() => inst.parseArgs(["--ref=-rf"]), /Invalid --ref/);
});

test("selectPlugins keeps opt-in plugins out unless requested", () => {
  assert.deepEqual(inst.selectPlugins(["a", "dataverse"], new Set()), { selected: ["a"], skipped: ["dataverse"] });
  assert.deepEqual(inst.selectPlugins(["a", "dataverse"], new Set(["dataverse"])), { selected: ["a", "dataverse"], skipped: [] });
});

test("parseMarketplaceManifest validates name and plugin names", () => {
  const ok = JSON.stringify({ name: "power-platform-skills", plugins: [{ name: "power-pages" }] });
  assert.equal(inst.parseMarketplaceManifest(ok).plugins.length, 1);
  assert.throws(() => inst.parseMarketplaceManifest(JSON.stringify({ name: "other", plugins: [] })), /expected/);
  assert.throws(() => inst.parseMarketplaceManifest(JSON.stringify({ name: "power-platform-skills", plugins: [{ name: "../x" }] })), /name/);
});

test("resolveSource: relative, git-subdir, and refusals", () => {
  assert.deepEqual(inst.resolveSource({ source: "./plugins/pcf" }), { repo: "upstream", subdir: "plugins/pcf" });
  const dv = inst.resolveSource({ source: { source: "git-subdir", url: "microsoft/Dataverse-skills", path: ".github/plugins/dataverse" } });
  assert.equal(dv.repo.url, "https://github.com/microsoft/Dataverse-skills.git");
  assert.equal(dv.subdir, ".github/plugins/dataverse");
  const gh = inst.resolveSource({ source: { source: "github", repo: "microsoft/Dataverse-skills", path: ".github/plugins/dataverse" } });
  assert.deepEqual([gh.repo.key, gh.subdir], ["microsoft__Dataverse-skills", ".github/plugins/dataverse"]);
  assert.match(inst.resolveSource({ source: { source: "github", repo: "https://evil.example/x" , path: "p" } }).error, /unsupported github/);
  assert.match(inst.resolveSource({ source: "./../evil" }).error, /unsupported/);
  assert.match(inst.resolveSource({ source: "/abs" }).error, /unsupported/);
  assert.match(inst.resolveSource({ source: { source: "git-subdir", url: "o/r", path: "../x" } }).error, /unsafe/);
  assert.match(inst.resolveSource({ source: { source: "git-subdir", url: "http://evil/x.git", path: "p" } }).error, /unsupported/);
  assert.match(inst.resolveSource({ source: { source: "npm", package: "x" } }).error, /unsupported source type 'npm'/);
});

test("normalizeRepo accepts only GitHub owner/repo forms", () => {
  assert.equal(inst.normalizeRepo("microsoft/Dataverse-skills").key, "microsoft__Dataverse-skills");
  assert.equal(inst.normalizeRepo("https://github.com/a/b.git").url, "https://github.com/a/b.git");
  assert.equal(inst.normalizeRepo("https://evil.example/a/b"), null);
  assert.equal(inst.normalizeRepo("--upload-pack=x"), null);
});

test("parsePacAuthList reads active profile and user", () => {
  const sample = [
    "Index Active Kind      Name Friendly Name Url                          User               Cloud  Type",
    "[1]         UNIVERSAL                     https://a.crm.dynamics.com/ other@contoso.com  Public User",
    "[2]   *     UNIVERSAL                     https://b.crm.dynamics.com/ Me@Contoso.com     Public User",
  ].join("\n");
  const p = inst.parsePacAuthList(sample);
  assert.equal(p.length, 2);
  assert.equal(p[1].active, true); assert.equal(p[1].user, "Me@Contoso.com"); assert.equal(p[0].active, false);
  assert.deepEqual(inst.parsePacAuthList("No profiles were found on this computer."), []);
});

test("sameIdentity is case-insensitive", () => {
  assert.ok(inst.sameIdentity("Me@Contoso.com", "me@contoso.com"));
  assert.ok(!inst.sameIdentity("a@x.com", "b@x.com"));
  assert.ok(!inst.sameIdentity(null, "b@x.com"));
});

function signInDeps(pacOut, azResult) {
  const lines = [];
  return {
    lines,
    out: inst.makeOut((s) => lines.push(s)),
    run: (cmd, args) => (cmd === "pac" ? { ok: true, output: pacOut } : azResult),
  };
}
const PAC_ME = "[1]   *     UNIVERSAL   https://b.crm.dynamics.com/ me@contoso.com Public User";

test("checkSignIn: matching accounts, no complaints", () => {
  const d = signInDeps(PAC_ME, { ok: true, output: "ME@contoso.com" });
  const r = inst.checkSignIn(d, { pac: true, az: true });
  assert.equal(r.mismatch, false); assert.deepEqual(inst.signInFixes(r), []);
});

test("checkSignIn: different accounts are flagged with fix commands", () => {
  const d = signInDeps(PAC_ME, { ok: true, output: "someone.else@contoso.com" });
  const r = inst.checkSignIn(d, { pac: true, az: true });
  assert.equal(r.mismatch, true);
  assert.ok(d.lines.some((l) => /DIFFERENT accounts/.test(l)));
  assert.ok(inst.signInFixes(r).some((l) => l.startsWith("az logout && az login")));
});

test("checkSignIn: signed out gives exact commands and never signs in", () => {
  const calls = [];
  const d = { out: inst.makeOut(() => {}), run: (cmd, args) => { calls.push([cmd, ...args].join(" ")); return cmd === "pac" ? { ok: true, output: "No profiles were found" } : { ok: false, output: "Please run 'az login'" }; } };
  const r = inst.checkSignIn(d, { pac: true, az: true });
  const fixes = inst.signInFixes(r).join("\n");
  assert.match(fixes, /pac auth create/); assert.match(fixes, /az login/);
  assert.deepEqual(calls, ["pac auth list", "az account show --query user.name -o tsv"]);
});

test("listedPlugins matches whole names only", () => {
  const has = inst.listedPlugins("power-pages-extra  1.0\npcf  2.0\n");
  assert.ok(has("pcf")); assert.ok(!has("power-pages")); assert.ok(!has("pc"));
});

test("devin CLI candidates follow the documented locations", () => {
  assert.deepEqual(inst.devinCliCandidates({ platform: "linux", env: {}, home: "/h" }), [path.join("/h", ".local", "bin", "devin")]);
  assert.match(inst.devinCliCandidates({ platform: "win32", env: { LOCALAPPDATA: "C:\\L" }, home: "C:\\h" })[0], /devin[\\/]bin[\\/]devin\.exe$/);
});

test("defaultDataDir per platform", () => {
  assert.match(inst.defaultDataDir({ platform: "darwin", env: {}, home: "/h" }), /Library[\\/]Application Support/);
  assert.equal(inst.defaultDataDir({ platform: "linux", env: { XDG_DATA_HOME: "/x" }, home: "/h" }), path.join("/x", "power-platform-skills-devin"));
});

test("envDependentServers flags launchers that read the env var without the placeholder", () => {
  const bad = JSON.stringify({ mcpServers: {
    pw: { command: "node", args: ["-e", "const r=process.env.PLUGIN_ROOT||process.env.CLAUDE_PLUGIN_ROOT;"] },
    ok1: { command: "node", args: ["-e", "const r=process.env.CLAUDE_PLUGIN_ROOT||process.argv[1]", "${CLAUDE_PLUGIN_ROOT}"] },
    hosted: { type: "http", url: "https://learn.microsoft.com/api/mcp" },
    dnx: { command: "dnx", args: ["Some.Package", "--yes"] },
  } });
  assert.deepEqual(inst.envDependentServers(bad), ["pw"]);
  assert.deepEqual(inst.envDependentServers("not json"), []);
});

test("classifyRef separates real pins from names and abbreviations", () => {
  assert.equal(inst.classifyRef("a".repeat(40)), "sha");
  assert.equal(inst.classifyRef("abc1234"), "short-sha");
  assert.equal(inst.classifyRef("main"), "name");
  assert.equal(inst.classifyRef("v1.2.0"), "name");
});

test("installSource: git form vs clone folder", () => {
  assert.equal(inst.installSource({ slug: "microsoft/power-platform-skills", subdir: "plugins/pcf" }), "microsoft/power-platform-skills#plugins/pcf");
  assert.equal(inst.installSource({ cloneDir: "/c/x" }), "/c/x");
  assert.equal(inst.rawUrl("a/b", null, ".claude-plugin\\marketplace.json"), "https://raw.githubusercontent.com/a/b/HEAD/.claude-plugin/marketplace.json");
});

// ── Integration against a local git "upstream", a GitHub stand-in and a fake devin ─
const git = (cwd, ...args) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", ...args], { cwd, stdio: "pipe" }).toString().trim();

const MCP_NEEDS_ENV = JSON.stringify({ mcpServers: { playwright: { command: "node", args: ["-e", "const r=process.env.PLUGIN_ROOT||process.env.CLAUDE_PLUGIN_ROOT;"] } } });

function makeUpstream(root) {
  const up = path.join(root, "upstream");
  fs.mkdirSync(up, { recursive: true });
  git(up, "init", "-q");
  const add = (name, version) => {
    const dir = path.join(up, "plugins", name, ".claude-plugin");
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "plugin.json"), JSON.stringify({ name, version }));
  };
  add("alpha", "1"); add("beta", "1");
  fs.writeFileSync(path.join(up, "plugins", "alpha", ".mcp.json"), MCP_NEEDS_ENV);
  fs.mkdirSync(path.join(up, ".claude-plugin"));
  const market = (extra = []) => JSON.stringify({
    name: "power-platform-skills",
    plugins: [{ name: "alpha", source: "./plugins/alpha" }, { name: "beta", source: "./plugins/beta" },
      { name: "dataverse", source: { source: "github", repo: "microsoft/Dataverse-skills", path: ".github/plugins/dataverse" } }, ...extra],
  });
  fs.writeFileSync(path.join(up, ".claude-plugin", "marketplace.json"), market());
  git(up, "add", "-A"); git(up, "commit", "-qm", "one");
  const first = git(up, "rev-parse", "HEAD");
  // A new upstream plugin appears in a later commit; it must be picked up at run time.
  add("gamma", "1");
  fs.writeFileSync(path.join(up, ".claude-plugin", "marketplace.json"), market([{ name: "gamma", source: "./plugins/gamma" }]));
  git(up, "add", "-A"); git(up, "commit", "-qm", "two");
  return { dir: up, url: `file://${up}`, first };
}

function harness(t, extraEnv = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "ppsd-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const upstream = makeUpstream(root);
  const stateFile = path.join(root, "state.json");
  const fake = path.join(root, win ? "devin.cmd" : "devin");
  fs.copyFileSync(path.join(__dirname, "fake-devin.js"), fake);
  fs.chmodSync(fake, 0o755);
  Object.assign(process.env, { FAKE_DEVIN_STATE: stateFile }, extraEnv);
  t.after(() => { for (const k of ["FAKE_DEVIN_STATE", "FAKE_DEVIN_SIGNED_OUT", "FAKE_DEVIN_INPLACE_FAIL", "FAKE_DEVIN_FRESH_FAIL", "FAKE_DEVIN_AMBIGUOUS"]) delete process.env[k]; });
  const lines = [];
  const urls = [];
  // GitHub stand-in: serves the working tree of the local upstream (its latest commit) for raw.githubusercontent.com URLs.
  const fetchText = async (url) => {
    urls.push(url);
    if (url === "https://api.github.com/repos/microsoft/power-platform-skills/commits/HEAD") return git(upstream.dir, "rev-parse", "HEAD");
    const m = /^https:\/\/raw\.githubusercontent\.com\/microsoft\/power-platform-skills\/[^/]+\/(.+)$/.exec(url);
    const file = m && path.join(upstream.dir, m[1]);
    if (!file || !fs.existsSync(file)) throw new Error(`HTTP 404 from ${url}`);
    return fs.readFileSync(file, "utf8");
  };
  const dataDir = path.join(root, "data");
  const go = (args, deps = {}) => inst.main(
    ["--data-dir", dataDir, "--no-install-tools", ...args],
    { out: inst.makeOut((s) => lines.push(s)), isTTY: false, home: root, fetchText,
      which: (c) => (c === "devin" ? fake : c === "git" ? inst.resolveCommand("git") : null), ...deps });
  const state = () => JSON.parse(fs.readFileSync(stateFile, "utf8"));
  return { root, dataDir, upstream, lines, urls, go, state, text: () => lines.join("\n"), stateFile };
}

test("default install: straight from GitHub, no clone, --local, dataverse opt-in", { skip: win }, async (t) => {
  const h = harness(t);
  assert.equal(await h.go(["--yes"]), 0, h.text());
  const s = h.state();
  assert.deepEqual(Object.keys(s.local).sort(), ["alpha", "beta", "gamma"]);
  assert.equal(s.local.alpha, "microsoft/power-platform-skills#plugins/alpha");
  assert.deepEqual(s.personal, []);
  const installs = s.calls.filter((c) => c[1] === "install");
  assert.ok(installs.length === 3 && installs.every((c) => c.includes("--local") && c.includes("--yes")));
  assert.ok(!fs.existsSync(h.dataDir), "no clone should be made in default mode");
  assert.match(h.text(), /Skipping dataverse/);
  const head = git(h.upstream.dir, "rev-parse", "HEAD");
  assert.match(h.text(), new RegExp(`latest commit ${head.slice(0, 12)}`));
  assert.match(h.text(), new RegExp(`node install.js --yes --ref ${head}`));
  assert.equal(await h.go(["--yes", "--include-dataverse", "--dry-run"]), 0);
  assert.match(h.text(), /microsoft\/Dataverse-skills#\.github\/plugins\/dataverse/);
});

test("warns which MCP servers cannot start (env var not set by Devin)", { skip: win }, async (t) => {
  const h = harness(t);
  assert.equal(await h.go(["--yes"]), 0, h.text());
  assert.match(h.text(), /won't start in Devin/);
  assert.match(h.text(), /alpha: playwright/);
  assert.doesNotMatch(h.text(), /beta: /);
});

test("re-run updates in place: no duplicates, reported as updated", { skip: win }, async (t) => {
  const h = harness(t);
  assert.equal(await h.go(["--yes"]), 0);
  h.lines.length = 0;
  assert.equal(await h.go(["--yes"]), 0, h.text());
  assert.deepEqual(Object.keys(h.state().local).sort(), ["alpha", "beta", "gamma"]);
  assert.match(h.text(), /Updated \(re-installed from upstream\): alpha, beta, gamma/);
});

test("--reinstall removes with --local then installs again", { skip: win }, async (t) => {
  const h = harness(t);
  await h.go(["--yes"]);
  assert.equal(await h.go(["--yes", "--reinstall"]), 0, h.text());
  const calls = h.state().calls;
  assert.equal(calls.filter((c) => c[1] === "remove" && c.includes("--local")).length, 3);
  assert.equal(calls.filter((c) => c[1] === "install").length, 6);
});

test("--ref installs from a clone at that commit; the next unpinned run goes back to GitHub", { skip: win }, async (t) => {
  const h = harness(t);
  assert.equal(await h.go(["--yes", "--upstream", h.upstream.url, "--ref", h.upstream.first]), 0, h.text());
  let s = h.state();
  assert.deepEqual(Object.keys(s.local).sort(), ["alpha", "beta"]); // gamma did not exist at that commit
  assert.ok(s.local.alpha.includes(path.join("repos", "microsoft__power-platform-skills")), "installs from the clone folder");
  assert.equal(h.urls.length, 0, "pinned mode reads the clone, not GitHub");
  h.lines.length = 0;
  assert.equal(await h.go(["--yes"]), 0, h.text());
  s = h.state();
  assert.ok("gamma" in s.local);
  assert.equal(s.local.alpha, "microsoft/power-platform-skills#plugins/alpha");
  // A GitHub install over a folder install would be a second entry in Devin, so the old one is replaced first.
  assert.match(h.text(), /came from a different source/);
  assert.match(h.text(), /Switched source \(old entry replaced\): alpha, beta/);
  assert.ok(s.calls.some((c) => c[1] === "remove" && c[2] === "alpha" && c.includes("--local")));
  assert.ok(!s.calls.some((c) => c[1] === "remove" && c[2] === "gamma"), "a plugin that was not installed is not removed");
});

test("switching from a GitHub install to --ref replaces the old entry; a same-source re-run does not", { skip: win }, async (t) => {
  const h = harness(t);
  assert.equal(await h.go(["--yes"]), 0, h.text());
  h.state().calls.length = 0;
  h.lines.length = 0;
  assert.equal(await h.go(["--yes"]), 0, h.text());
  assert.ok(!h.state().calls.some((c) => c[1] === "remove"), "same source: plain update, no removal");
  assert.doesNotMatch(h.text(), /Switched source/);
  h.lines.length = 0;
  assert.equal(await h.go(["--yes", "--upstream", h.upstream.url, "--ref", h.upstream.first]), 0, h.text());
  assert.match(h.text(), /Switched source \(old entry replaced\): alpha, beta/);
  assert.ok(h.state().local.alpha.includes("repos"));
  h.lines.length = 0;
  assert.equal(await h.go(["--yes", "--upstream", h.upstream.url, "--ref", h.upstream.first]), 0, h.text());
  assert.doesNotMatch(h.text(), /Switched source/, "pinned re-run over a pinned install is a plain update");
});

test("--ref warns for branch names and abbreviated hashes, not for a full hash", { skip: win }, async (t) => {
  const h = harness(t);
  await h.go(["--yes", "--dry-run", "--upstream", h.upstream.url, "--ref", h.upstream.first]);
  assert.doesNotMatch(h.text(), /branch or tag name|abbreviated/);
  assert.doesNotMatch(h.text(), /freeze a version later/); // already pinned
  h.lines.length = 0;
  await h.go(["--yes", "--dry-run", "--upstream", h.upstream.url, "--ref", "HEAD"]);
  assert.match(h.text(), /branch or tag name/);
  h.lines.length = 0;
  await h.go(["--yes", "--dry-run", "--upstream", h.upstream.url, "--ref", h.upstream.first.slice(0, 8)]);
  assert.match(h.text(), /abbreviated hash/);
});

test("a plugin already synced to the account is reported, not silently kept", { skip: win }, async (t) => {
  const h = harness(t);
  fs.writeFileSync(h.stateFile, JSON.stringify({ local: {}, personal: ["alpha"], calls: [] }));
  assert.equal(await h.go(["--yes", "--reinstall"]), 1);
  assert.match(h.text(), /synced to your Devin account/);
  assert.ok("beta" in h.state().local);
});

test("unreachable upstream manifest: clear failure, nothing installed", { skip: win }, async (t) => {
  const h = harness(t);
  assert.equal(await h.go(["--yes"], { fetchText: async (u) => { throw new Error(`HTTP 503 from ${u}`); } }), 1);
  assert.match(h.text(), /Could not read upstream's marketplace manifest/);
  assert.ok(!fs.existsSync(h.stateFile) || h.state().calls.every((c) => c[0] === "--version"));
});

test("in-place update refused by Devin: removes with --local and installs fresh", { skip: win }, async (t) => {
  const h = harness(t, { FAKE_DEVIN_INPLACE_FAIL: "alpha" });
  assert.equal(await h.go(["--yes"]), 0, h.text());
  h.lines.length = 0;
  assert.equal(await h.go(["--yes"]), 0, h.text());
  assert.match(h.text(), /could not update it in place/);
  assert.match(h.text(), /Updated \(re-installed from upstream\): alpha, beta, gamma/);
  const calls = h.state().calls;
  assert.equal(calls.filter((c) => c[1] === "remove" && c[2] === "alpha" && c.includes("--local")).length, 1);
  assert.equal(calls.filter((c) => c[1] === "remove" && c[2] === "beta").length, 0, "other plugins are not removed");
  assert.ok("alpha" in h.state().local);
});

test("ambiguous name (two local installs): removes each qualified entry with --local and installs fresh", { skip: win }, async (t) => {
  const h = harness(t, { FAKE_DEVIN_INPLACE_FAIL: "alpha", FAKE_DEVIN_AMBIGUOUS: "alpha" });
  assert.equal(await h.go(["--yes"]), 0, h.text());
  h.lines.length = 0;
  assert.equal(await h.go(["--yes"]), 0, h.text());
  assert.match(h.text(), /2 installs share this name/);
  assert.doesNotMatch(h.text(), /WITHOUT --local/);
  const rm = h.state().calls.filter((c) => c[1] === "remove" && c[2].includes("/"));
  assert.equal(rm.length, 2);
  assert.ok(rm.every((c) => c.includes("--local")));
  assert.ok("alpha" in h.state().local);
});

test("fallback never removes an account-wide plugin; says so", { skip: win }, async (t) => {
  const h = harness(t, { FAKE_DEVIN_INPLACE_FAIL: "alpha" });
  fs.writeFileSync(h.stateFile, JSON.stringify({ local: { alpha: "x#plugins/alpha" }, personal: ["alpha"], calls: [] }));
  assert.equal(await h.go(["--yes"]), 1);
  assert.match(h.text(), /synced to your Devin account/);
});

test("if the fresh install fails after a removal, the plugin is reported as missing with a retry command", { skip: win }, async (t) => {
  const h = harness(t, { FAKE_DEVIN_INPLACE_FAIL: "alpha", FAKE_DEVIN_FRESH_FAIL: "alpha" });
  fs.writeFileSync(h.stateFile, JSON.stringify({ local: { alpha: "x#plugins/alpha" }, personal: [], calls: [] }));
  assert.equal(await h.go(["--yes"]), 1);
  assert.match(h.text(), /alpha was removed and could not be installed again/);
  assert.match(h.text(), /currently NOT installed/);
  assert.match(h.text(), /devin plugins install --local microsoft\/power-platform-skills#plugins\/alpha --yes/);
  assert.ok(!("alpha" in h.state().local));
});

test("--reinstall that fails after removing also says the plugin is missing", { skip: win }, async (t) => {
  const h = harness(t, { FAKE_DEVIN_FRESH_FAIL: "beta" });
  fs.writeFileSync(h.stateFile, JSON.stringify({ local: { beta: "x#plugins/beta" }, personal: [], calls: [] }));
  assert.equal(await h.go(["--yes", "--reinstall"]), 1);
  assert.match(h.text(), /beta was removed and could not be installed again/);
});

test("piped without --yes: refuses rather than skipping the trust prompt", { skip: win }, async (t) => {
  const h = harness(t);
  assert.equal(await h.go([]), 1);
  assert.match(h.text(), /--yes/);
  assert.ok(!fs.existsSync(h.stateFile) || h.state().calls.every((c) => c[0] === "--version"));
});

test("signed-out Devin: stops with the auth hint", { skip: win }, async (t) => {
  const h = harness(t, { FAKE_DEVIN_SIGNED_OUT: "1" });
  assert.equal(await h.go(["--yes"]), 1);
  assert.match(h.text(), /devin auth login/);
});

test("devin missing: clear, actionable message and non-zero exit", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "ppsd-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const lines = [];
  const code = await inst.main(["--yes"], { out: inst.makeOut((s) => lines.push(s)), which: () => null, home: root, env: {}, isTTY: false });
  assert.equal(code, 1);
  assert.match(lines.join("\n"), /devin.*not found/i);
  assert.match(lines.join("\n"), /new terminal/i);
});

test("dry run installs nothing", { skip: win }, async (t) => {
  const h = harness(t);
  assert.equal(await h.go(["--yes", "--dry-run"]), 0, h.text());
  assert.deepEqual(h.state().calls.filter((c) => c[1] === "install"), []);
  assert.match(h.text(), /dry run/);
});
