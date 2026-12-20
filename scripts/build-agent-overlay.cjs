const fs = require("node:fs");
const path = require("node:path");
const { createHash } = require("node:crypto");
const { execFile } = require("node:child_process");
const { promisify } = require("node:util");

async function buildAgentTracker(outputDirectory = path.join(__dirname, "../out/native")) {
  const source = path.join(__dirname, "../src/agent-window-tracker.cs");
  const manifest = path.join(__dirname, "../src/agent-overlay.manifest");
  const hash = createHash("sha256");
  hash.update(fs.readFileSync(source));
  hash.update(fs.readFileSync(manifest));
  const output = path.join(outputDirectory, `agent-window-tracker-${hash.digest("hex").slice(0, 16)}.exe`);
  if (fs.existsSync(output)) return output;
  fs.mkdirSync(outputDirectory, { recursive: true });
  const framework = path.join(process.env.WINDIR || "C:\\Windows", "Microsoft.NET/Framework64/v4.0.30319");
  const temporary = `${output}.${process.pid}.exe`;
  try {
    await promisify(execFile)(path.join(framework, "csc.exe"), [
      "/nologo", "/target:exe", "/platform:x64", "/optimize+",
      `/out:${temporary}`,
      `/win32manifest:${manifest}`,
      `/reference:${path.join(framework, "System.dll")}`,
      source,
    ], { windowsHide: true, timeout: 60_000 });
    fs.renameSync(temporary, output);
  } catch (error) {
    fs.rmSync(temporary, { force: true });
    throw new Error(`Agent window tracker build failed: ${error.stdout || error.message}`);
  }
  return output;
}

module.exports = { buildAgentTracker };
if (require.main === module) buildAgentTracker().then((output) => console.log(output)).catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
