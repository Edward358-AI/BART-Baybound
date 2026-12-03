import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.join(__dirname, "../..");

// Next blocks its dev scripts for any host but localhost, so a phone opening
// http://<this PC's IP>:3000 (pnpm dev:host) gets a page that never hydrates. Allow this
// machine's own LAN addresses.
const lanAddresses = Object.values(os.networkInterfaces())
  .flat()
  .filter((net) => net && net.family === "IPv4" && !net.internal)
  .map((net) => net.address);

/** @type {import("next").NextConfig} */
const nextConfig = {
  outputFileTracingRoot: repoRoot,
  allowedDevOrigins: lanAddresses,
  turbopack: {
    root: repoRoot,
  },
  transpilePackages: ["@baybound/bart-data", "@baybound/bart-math", "@baybound/bart-ui"],
};

export default nextConfig;
