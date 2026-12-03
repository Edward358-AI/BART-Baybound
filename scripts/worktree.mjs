// Sets up one agent's git worktree beside the main checkout (AGENTS.md, "Two agents, two
// worktrees"). Git only checks out tracked files, so this also brings over the gitignored
// files a checkout needs to run: `.env`, the map tiles, and `node_modules`.
//
// Usage: node scripts/worktree.mjs <name> <web port> <api port>
import { execFileSync, execSync } from "node:child_process";
import { copyFileSync, existsSync, linkSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

const [name, webPort, apiPort] = process.argv.slice(2);
if (!/^[a-z][a-z0-9-]*$/.test(name ?? "") || !(Number(webPort) > 0) || !(Number(apiPort) > 0)) {
  console.error("Usage: node scripts/worktree.mjs <name> <web port> <api port>");
  process.exit(1);
}

const run = (cmd, args, cwd) => execFileSync(cmd, args, { cwd, encoding: "utf8" }).trim();

// The main checkout owns the shared .git folder, wherever this script is run from.
const main = path.dirname(
  run("git", ["rev-parse", "--path-format=absolute", "--git-common-dir"], process.cwd()),
);
const dir = path.resolve(main, "..", `${path.basename(main)}-${name}`);
if (existsSync(dir)) {
  console.error(`${dir} already exists.`);
  process.exit(1);
}

// Branch `name` from origin/main (where work lands), or reuse the branch if it's already there.
let branchExists = true;
try {
  run("git", ["rev-parse", "--verify", "--quiet", `refs/heads/${name}`], main);
} catch {
  branchExists = false;
}
run("git", ["fetch", "origin"], main);
run(
  "git",
  ["worktree", "add", dir, ...(branchExists ? [name] : ["-b", name, "--no-track", "origin/main"])],
  main,
);

// The backend reads the root .env, so the API port goes there.
const envFile = path.join(main, ".env");
if (existsSync(envFile)) {
  const env = readFileSync(envFile, "utf8");
  writeFileSync(
    path.join(dir, ".env"),
    /^PORT=.*$/m.test(env)
      ? env.replace(/^PORT=.*$/m, `PORT=${apiPort}`)
      : `${env.trimEnd()}\nPORT=${apiPort}\n`,
  );
} else {
  console.warn("No .env in the main checkout; the backend will use .env.example's demo key.");
}
writeFileSync(
  path.join(dir, "apps/web/.env.local"),
  `NEXT_PUBLIC_API_URL=http://localhost:${apiPort}\n`,
);

// 195 MB of map tiles: a hard link costs no disk space; copy if linking isn't possible.
const tiles = "apps/web/public/map/bay-area.pmtiles";
if (existsSync(path.join(main, tiles))) {
  try {
    linkSync(path.join(main, tiles), path.join(dir, tiles));
  } catch {
    copyFileSync(path.join(main, tiles), path.join(dir, tiles));
  }
} else {
  console.warn(
    `No ${tiles} in the main checkout; the street map will be blank (see apps/web/README.md).`,
  );
}

// A command string, because Windows runs pnpm through a .cmd shim that needs a shell.
execSync("pnpm install", { cwd: dir, stdio: "inherit" });

console.log(`
Worktree ready: ${dir} (branch ${name})
  Web app: pnpm --filter @tidebound/web dev --port ${webPort}
  Backend: pnpm --filter @tidebound/backend dev   (port ${apiPort}; it polls BART, so ask first)`);
