/**
 * Every environment variable the app reads, in one place, with defaults that
 * let a developer run it locally without a .env file.
 */
export const config = {
  port: Number(process.env.PORT ?? 3000),
  appUrl: process.env.APP_URL ?? 'http://localhost:3000',

  databaseUrl: process.env.DATABASE_URL ?? 'postgres://postgres:postgres@localhost:5432/twiggy',

  // Mixed into every token before hashing, so a leaked database alone is not enough
  // to impersonate a user.
  tokenPepper: process.env.TOKEN_PEPPER ?? 'dev-pepper-not-for-production',
  sessionTtlDays: Number(process.env.SESSION_TTL_DAYS ?? 30),

  // A confirmation id is valid for ten minutes and only for the cart it was minted for.
  confirmationTtlSeconds: Number(process.env.CONFIRMATION_TTL_SECONDS ?? 600),

  // Any order above this needs a second, explicit acknowledgement (M5 budget guard).
  overBudgetThreshold: Number(process.env.OVER_BUDGET_THRESHOLD ?? 2000),

  // The order-status simulator advances this many times faster than real time.
  // 1 = real minutes; raise it for a demo where you want to watch a delivery happen.
  simTimeScale: Number(process.env.SIM_TIME_SCALE ?? 1),

  geminiApiKey: process.env.GEMINI_API_KEY ?? '',
  geminiModel: process.env.GEMINI_MODEL ?? 'gemini-3.5-flash-lite',

  isProduction: process.env.NODE_ENV === 'production',
} as const;
