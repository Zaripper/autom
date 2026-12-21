import { z } from 'zod';

export interface Config {
  anthropicApiKey: string | undefined;
  model: string;
  storeName: string;
  currency: string;
  webhookPort: number;
  dashboardPort: number;
  dbPath: string;
  dryRun: boolean;
  replyDelayMs: number;
  systemPromptFile: string;
  storeRulesFile: string;
  meta: {
    graphVersion: string;
    verifyToken: string | undefined;
    appSecrets: string[];
    messengerToken: string | undefined;
    instagramToken: string | undefined;
    instagramApiBase: string;
  };
  stock: {
    provider: 'csv' | 'command';
    csvPath: string;
    command: string | undefined;
    commandArgs: string[];
  };
}

const envSchema = z.object({
  ANTHROPIC_API_KEY: z.string().optional(),
  CLAUDE_MODEL: z.string().default('claude-sonnet-5-5'),
  STORE_NAME: z.string().default('our store'),
  STORE_CURRENCY: z.string().default('DZD'),
  WEBHOOK_PORT: z.coerce.number().int().default(3000),
  DASHBOARD_PORT: z.coerce.number().int().default(3001),
  DB_PATH: z.string().default('./data/autom.db'),
  DRY_RUN: z.enum(['true', 'false']).default('false'),
  REPLY_DELAY_MS: z.coerce.number().int().min(0).default(1500),
  SYSTEM_PROMPT_FILE: z.string().default('./prompts/system.md'),
  STORE_RULES_FILE: z.string().default('./prompts/store-rules.md'),
  META_GRAPH_VERSION: z.string().default('v25.0'),
  META_VERIFY_TOKEN: z.string().optional(),
  META_APP_SECRET: z.string().optional(),
  INSTAGRAM_APP_SECRET: z.string().optional(),
  MESSENGER_PAGE_TOKEN: z.string().optional(),
  INSTAGRAM_TOKEN: z.string().optional(),
  INSTAGRAM_API_BASE: z.string().default('https://graph.instagram.com'),
  STOCK_PROVIDER: z.enum(['csv', 'command']).default('csv'),
  STOCK_CSV_PATH: z.string().default('./data/stock.sample.csv'),
  STOCK_COMMAND: z.string().optional(),
  STOCK_COMMAND_ARGS: z.string().default('[]'),
});

const blank = (v: string | undefined) => (v && v.trim() !== '' ? v.trim() : undefined);

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const clean = Object.fromEntries(Object.entries(env).map(([k, v]) => [k, blank(v)]));
  const e = envSchema.parse(clean);

  let commandArgs: string[];
  try {
    commandArgs = z.array(z.string()).parse(JSON.parse(e.STOCK_COMMAND_ARGS));
  } catch {
    throw new Error('STOCK_COMMAND_ARGS must be a JSON array of strings, e.g. ["scripts/stock-adapter.mjs"]');
  }

  return {
    anthropicApiKey: e.ANTHROPIC_API_KEY,
    model: e.CLAUDE_MODEL,
    storeName: e.STORE_NAME,
    currency: e.STORE_CURRENCY,
    webhookPort: e.WEBHOOK_PORT,
    dashboardPort: e.DASHBOARD_PORT,
    dbPath: e.DB_PATH,
    dryRun: e.DRY_RUN === 'true',
    replyDelayMs: e.REPLY_DELAY_MS,
    systemPromptFile: e.SYSTEM_PROMPT_FILE,
    storeRulesFile: e.STORE_RULES_FILE,
    meta: {
      graphVersion: e.META_GRAPH_VERSION,
      verifyToken: e.META_VERIFY_TOKEN,
      appSecrets: [e.META_APP_SECRET, e.INSTAGRAM_APP_SECRET].filter((s): s is string => !!s),
      messengerToken: e.MESSENGER_PAGE_TOKEN,
      instagramToken: e.INSTAGRAM_TOKEN,
      instagramApiBase: e.INSTAGRAM_API_BASE.replace(/\/$/, ''),
    },
    stock: {
      provider: e.STOCK_PROVIDER,
      csvPath: e.STOCK_CSV_PATH,
      command: e.STOCK_COMMAND,
      commandArgs,
    },
  };
}

/** Returns human-readable problems that would stop the daemon from working. */
export function configProblems(c: Config, opts: { needsMeta: boolean }): string[] {
  const p: string[] = [];
  if (!c.anthropicApiKey) p.push('ANTHROPIC_API_KEY is missing (create one at console.anthropic.com).');
  if (c.stock.provider === 'command' && !c.stock.command) p.push('STOCK_PROVIDER=command needs STOCK_COMMAND.');
  if (opts.needsMeta) {
    if (!c.meta.verifyToken) p.push('META_VERIFY_TOKEN is missing (any secret string you choose; Meta echoes it back during setup).');
    if (c.meta.appSecrets.length === 0) p.push('META_APP_SECRET is missing (needed to verify that webhooks really come from Meta).');
    if (!c.dryRun && !c.meta.messengerToken && !c.meta.instagramToken) {
      p.push('Set MESSENGER_PAGE_TOKEN and/or INSTAGRAM_TOKEN, or use DRY_RUN=true to test without sending.');
    }
  }
  return p;
}
