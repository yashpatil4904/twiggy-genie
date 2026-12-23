import type { AddressInfo } from "node:net";
import { pathToFileURL } from "node:url";
import { openAiLlm, type Llm } from "./agent/llm.ts";
import { createApp } from "./app.ts";
import { startSimulator } from "./commerce/orders.ts";
import { config } from "./config.ts";
import { openDb } from "./db/db.ts";
import { seed } from "./db/seed.ts";

export async function startServer(options: { port?: number; dbDir?: string; llm?: Llm | null; simulate?: boolean } = {}) {
  const db = await openDb(options.dbDir ? { dir: options.dbDir, url: "" } : {});
  await seed(db);
  let port = options.port ?? config.port;
  const app = createApp({
    db,
    llm: options.llm === undefined ? openAiLlm() : options.llm,
    mcpUrl: () => `http://127.0.0.1:${port}/mcp`,
  });
  const server = app.listen(port);
  await new Promise<void>((resolve, reject) => server.once("listening", resolve).once("error", reject));
  port = (server.address() as AddressInfo).port;
  const stopSimulator = options.simulate === false ? () => {} : startSimulator(db);
  return {
    db,
    url: `http://127.0.0.1:${port}`,
    async close() {
      stopSimulator();
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
      await db.close();
    },
  };
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { url } = await startServer();
  console.log(`Twiggy running at ${url}  (MCP endpoint: ${url}/mcp)`);
  if (!config.llm.apiKey || !config.llm.model) console.log("Genie chat is disabled until LLM_API_KEY and LLM_MODEL are set.");
}
