import { loadConfig } from "./config";
import { createBackendServer } from "./server";

async function main(): Promise<void> {
  const config = loadConfig();
  const server = createBackendServer({
    config,
    enablePoller: true,
  });

  const boundPort = await server.start(config.port);
  console.log(`tidebound-backend listening on http://localhost:${boundPort}`);
  console.log(
    config.stateDir
      ? `State persistence enabled: ${config.stateDir}`
      : "State persistence disabled (in-memory only)",
  );

  const shutdown = async (signal: string) => {
    console.log(`Received ${signal}, shutting down...`);
    await server.close();
    process.exit(0);
  };

  process.on("SIGINT", () => {
    void shutdown("SIGINT");
  });
  process.on("SIGTERM", () => {
    void shutdown("SIGTERM");
  });
}

void main();
