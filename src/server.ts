import "dotenv/config";
import { createApp } from "./app.js";
import { defaultConfig } from "./config.js";
import { providersFromEnv } from "./providers/index.js";

const mockOnly = process.env.MODELMUX_MOCK === "1";
const config = mockOnly ? { ...defaultConfig, defaultRoute: "mock" } : defaultConfig;
const providers = providersFromEnv(process.env);

const port = Number(process.env.PORT) || 8787;
createApp({ config, providers }).listen(port, () => {
  console.log(`modelmux listening on http://localhost:${port}`);
  console.log(`providers: ${[...providers.keys()].join(", ")}${mockOnly ? " (mock mode)" : ""}`);
});
