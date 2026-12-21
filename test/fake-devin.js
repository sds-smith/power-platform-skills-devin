#!/usr/bin/env node
// Minimal stand-in for the `devin` CLI, for tests. Behaviour mirrors only what the docs state.
// State lives in the JSON file named by FAKE_DEVIN_STATE: { local: {name: dir}, personal: [name], calls: [] }.
"use strict";
const fs = require("fs");
const path = require("path");

const file = process.env.FAKE_DEVIN_STATE;
const state = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : { local: {}, personal: [], calls: [] };
const args = process.argv.slice(2);
state.calls.push(args);
const save = () => fs.writeFileSync(file, JSON.stringify(state));
const done = (code, msg) => { save(); if (msg) (code ? console.error : console.log)(msg); process.exit(code); };

if (args[0] === "--version") done(0, "devin 0.0.0-fake");
if (process.env.FAKE_DEVIN_SIGNED_OUT) done(1, "Not signed in. Run `devin auth login`.");

if (args[0] === "plugins" && args[1] === "list") {
  const names = [...Object.keys(state.local), ...state.personal];
  done(0, names.map((n) => `${n}  1.0.0`).join("\n"));
}
if (args[0] === "plugins" && args[1] === "info") {
  const name = args[2];
  if ((process.env.FAKE_DEVIN_AMBIGUOUS || "").split(",").includes(name)) done(1, `Error: '${name}' is ambiguous — multiple installed plugins share that name; re-run with one of: repo#plugins/${name}, plugins/${name}`);
  const src = state.local[name];
  if (!src) done(1, `Error: no plugin named ${name}`);
  done(0, `${name}\n\n  Version      1.0.0\n  Source       ${fs.existsSync(src) ? src : "https://github.com/" + src}\n`);
}
if (args[0] === "plugins" && args[1] === "install") {
  const dir = args[args.indexOf("--local") + 1];
  if (!args.includes("--local")) done(1, "fake: tests only expect --local installs");
  if (!args.includes("--yes")) done(1, "fake: trust prompt needs --yes without a terminal");
  // A folder (pinned mode) or `owner/repo#path` (default mode); the fake names git sources after the last path segment.
  const name = fs.existsSync(dir) ? JSON.parse(fs.readFileSync(path.join(dir, ".claude-plugin", "plugin.json"), "utf8")).name
    : path.posix.basename(dir.split("#")[1] || "");
  if (!name) done(1, `fake: cannot install ${dir}`);
  // Behaviours observed on a real Devin: updating some plugins in place is refused, a fresh install works.
  if (state.local[name] && (process.env.FAKE_DEVIN_INPLACE_FAIL || "").split(",").includes(name)) {
    done(1, `Error: the hooks of 'https://github.com/x/y/plugins/${name}' could not be read; the installed version is kept`);
  }
  if (!state.local[name] && (process.env.FAKE_DEVIN_FRESH_FAIL || "").split(",").includes(name)) done(1, "Error: fresh install failed");
  state.local[name] = dir;
  done(0, `Installed ${name}`);
}
if (args[0] === "plugins" && args[1] === "remove") {
  const name = args[2];
  if ((process.env.FAKE_DEVIN_AMBIGUOUS || "").split(",").includes(name) && state.local[name]) {
    done(1, `Error: '${name}' is ambiguous — multiple installed plugins share that name; re-run with one of: repo#plugins/${name}, plugins/${name}`);
  }
  if (name.includes("/")) { delete state.local[name.split("/").pop()]; done(0, `Removed ${name}`); }
  if (args.includes("--local") && state.personal.includes(name)) done(1, "cannot remove a personal plugin with --local");
  delete state.local[name];
  done(0, `Removed ${name}`);
}
done(1, `fake devin: unsupported ${args.join(" ")}`);
