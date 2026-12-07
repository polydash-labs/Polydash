import { spawnSync } from "node:child_process";
import { existsSync, rmSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const dir = path.dirname(fileURLToPath(import.meta.url));
const nodeDir = path.dirname(process.execPath);
const npmCli = [
  path.join(nodeDir, "node_modules", "npm", "bin", "npm-cli.js"),
  path.join(nodeDir, "..", "lib", "node_modules", "npm", "bin", "npm-cli.js"),
].find((candidate) => existsSync(candidate));

if (!npmCli) {
  console.error("Could not find npm-cli.js next to Node.");
  process.exit(1);
}

for (let attempt = 1; attempt <= 3; attempt += 1) {
  const result = spawnSync(process.execPath, [npmCli, "install", "--omit=dev"], {
    cwd: dir,
    stdio: "inherit",
  });
  if (result.status === 0) process.exit(0);
  const reason = result.error ? result.error.code : `exit ${result.status}`;
  console.error(`computer-host install attempt ${attempt} failed (${reason})`);
  rmSync(path.join(dir, "node_modules"), { recursive: true, force: true });
}

process.exit(1);
