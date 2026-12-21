// Runs the real installer against real upstream, with a stand-in `devin`. Needs network + git.
"use strict";
const fs = require("fs");
const os = require("os");
const path = require("path");
const inst = require("../install.js");

(async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "ppsd-up-"));
  const stateFile = path.join(root, "state.json");
  const win = process.platform === "win32";
  // On Windows the check stops at planning (--dry-run): its .cmd shim cannot take the folder paths an install passes.
  const script = path.join(root, "fake-devin.js");
  fs.copyFileSync(path.join(__dirname, "fake-devin.js"), script);
  fs.chmodSync(script, 0o755);
  // Windows cannot execute an extensionless node script; use a .cmd shim (the installer supports batch launchers).
  const fake = win ? path.join(root, "devin.cmd") : script;
  if (win) fs.writeFileSync(fake, '@echo off\r\nnode "%~dp0fake-devin.js" %*\r\n');
  process.env.FAKE_DEVIN_STATE = stateFile;
  const lines = [];
  const code = await inst.main(
    ["--yes", "--include-dataverse", "--no-install-tools", ...(win ? ["--dry-run"] : []), "--data-dir", path.join(root, "data")],
    { out: inst.makeOut((s) => { lines.push(s); console.log(s); }), isTTY: false, home: root,
      which: (c) => (c === "devin" ? fake : c === "git" ? inst.resolveCommand("git") : null) });
  if (code !== 0) { console.error("::error::installer failed against upstream main"); process.exit(1); }
  if (!win) {
    const installed = Object.keys(JSON.parse(fs.readFileSync(stateFile, "utf8")).local);
    const joined = lines.join("\n");
    if (!/won't start in Devin/.test(joined) && process.env.EXPECT_MCP_WARNING) { console.error("::error::expected MCP warning missing"); process.exit(1); }
    if (installed.length < 5 || !installed.includes("dataverse")) { console.error(`::error::suspiciously few plugins: ${installed}`); process.exit(1); }
  }
  fs.rmSync(root, { recursive: true, force: true });
})();
