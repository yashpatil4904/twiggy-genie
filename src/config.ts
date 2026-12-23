import { existsSync } from "node:fs";

if (existsSync(".env")) process.loadEnvFile(".env");

const num = (value: string | undefined, fallback: number) =>
  value === undefined || value === "" || Number.isNaN(Number(value)) ? fallback : Number(value);

export const config = {
  port: num(process.env.PORT, 3000),
  databaseUrl: process.env.DATABASE_URL || "",
  dataDir: process.env.PGLITE_DIR || ".data/pg",
  llm: {
    baseUrl: process.env.LLM_BASE_URL || "https://generativelanguage.googleapis.com/v1beta/openai/",
    apiKey: process.env.LLM_API_KEY || "",
    model: process.env.LLM_MODEL || "",
    reasoningEffort: process.env.LLM_REASONING_EFFORT || "",
    priceIn: num(process.env.LLM_PRICE_IN, 0),
    priceOut: num(process.env.LLM_PRICE_OUT, 0),
  },
  enforceOpenHours: process.env.ENFORCE_OPEN_HOURS !== "false",
  confirmationTtlSeconds: num(process.env.CONFIRMATION_TTL_SECONDS, 300),
  simStepSeconds: num(process.env.SIM_STEP_SECONDS, 20),
  evalTokenEnabled: process.env.EVAL_TOKEN_ENABLED !== "false",
  highValueLimit: 2000,
  maxQuantity: 50,
};
