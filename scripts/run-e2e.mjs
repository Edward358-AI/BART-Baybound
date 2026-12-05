import { spawnSync } from "node:child_process";
import process from "node:process";

const apiPort = process.env.E2E_API_PORT ?? "4399";
const webPort = process.env.E2E_WEB_PORT ?? "3399";
const apiUrl = `http://127.0.0.1:${apiPort}`;

const env = {
  ...process.env,
  E2E_API_PORT: apiPort,
  E2E_WEB_PORT: webPort,
  NEXT_PUBLIC_API_URL: apiUrl,
};

const useShell = process.platform === "win32";

function quoteWinArg(arg) {
  return /[\s"]/.test(arg) ? `"${arg.replace(/"/g, '\\"')}"` : arg;
}

function runPnpm(args) {
  const result = useShell
    ? spawnSync(["pnpm", ...args.map(quoteWinArg)].join(" "), {
        stdio: "inherit",
        env,
        shell: true,
      })
    : spawnSync("pnpm", args, {
        stdio: "inherit",
        env,
      });
  if (result.error) {
    throw result.error;
  }
  if (result.status !== 0) {
    process.exit(result.status ?? 1);
  }
}

if (process.env.E2E_SKIP_BUILD !== "1") {
  runPnpm(["--filter", "@tidebound/web", "build"]);
}

runPnpm(["exec", "playwright", "test", ...process.argv.slice(2)]);
