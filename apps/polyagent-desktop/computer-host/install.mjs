import { spawnSync } from "node:child_process";
import { rmSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const dir = path.dirname(fileURLToPath(import.meta.url));
const npmCli = path.join(path.dirname(process.execPath), "node_modules", "npm", "bin", "npm-cli.js");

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
