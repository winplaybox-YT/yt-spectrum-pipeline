import pino from "pino";

export const logger = pino({
  level: process.env.LOG_LEVEL ?? "info",
  base: undefined,
  timestamp: pino.stdTimeFunctions.isoTime,
  redact: { paths: ["*.apiKey", "*.token", "*.accessToken", "*.refreshToken", "headers.*"], censor: "[redacted]" },
});

export type Logger = pino.Logger;
