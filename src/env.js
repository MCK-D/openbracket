import { createEnv } from "@t3-oss/env-nextjs";
import { z } from "zod";
export const env = createEnv({
  server: {
    DATABASE_URL: z.string().url(),
    AUTH_SECRET: z.string().min(32),
    /** Enables the start.gg connector; without it start.gg is simply not offered. */
    START_GG_TOKEN: z.string().optional(),
    /** Bearer secret of the scheduled source sync; the route is disabled without it. */
    CRON_SECRET: z.string().min(16).optional(),
    DEMO_AUTH_ENABLED: z.enum(["true", "false"]).default("false"),
    NODE_ENV: z
      .enum(["development", "test", "production"])
      .default("development"),
  },
  client: {},
  runtimeEnv: {
    DATABASE_URL: process.env.DATABASE_URL,
    AUTH_SECRET: process.env.AUTH_SECRET,
    START_GG_TOKEN: process.env.START_GG_TOKEN,
    CRON_SECRET: process.env.CRON_SECRET,
    DEMO_AUTH_ENABLED: process.env.DEMO_AUTH_ENABLED,
    NODE_ENV: process.env.NODE_ENV,
  },
  skipValidation: process.env.SKIP_ENV_VALIDATION === "true",
  emptyStringAsUndefined: true,
});
