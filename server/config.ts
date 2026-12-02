import { z } from 'zod'

const schema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  HOST: z.string().default('127.0.0.1'),
  PORT: z.coerce.number().int().min(1).max(65535).default(8788),
  AI_MODE: z.enum(['mock', 'live']).default('mock'),
  BAILIAN_API_KEY: z.string().trim().min(1).optional(),
  BAILIAN_BASE_URL: z.url().refine(value => ['https:', 'http:'].includes(new URL(value).protocol), 'Use an HTTP(S) endpoint').default('https://dashscope.aliyuncs.com/compatible-mode/v1'),
  BAILIAN_MODEL: z.string().trim().min(1).default('qwen-plus'),
  LLM_TIMEOUT_MS: z.coerce.number().int().min(1000).max(180000).default(60000),
  ALLOWED_ORIGINS: z.string().default('http://localhost:5174,http://127.0.0.1:5174,http://127.0.0.1:4174').transform(value => value.split(',').map(origin => z.url().parse(origin.trim()))),
  ENGLISH_DATABASE: z.string().default('data/english.sqlite'),
  ENGLISH_ACCESS_TOKEN: z.string().min(24).optional(),
  ENGLISH_MAX_OUTPUT_TOKENS: z.coerce.number().int().min(1000).max(16000).default(6000),
  ENGLISH_MONTHLY_BUDGET_CNY: z.coerce.number().positive().default(30),
  ENGLISH_INPUT_PRICE_PER_MILLION: z.coerce.number().nonnegative().default(0.8),
  ENGLISH_OUTPUT_PRICE_PER_MILLION: z.coerce.number().nonnegative().default(2.7),
}).superRefine((value, context) => {
  if (value.AI_MODE === 'live' && !value.BAILIAN_API_KEY) context.addIssue({ code: 'custom', path: ['BAILIAN_API_KEY'], message: 'Live mode requires BAILIAN_API_KEY' })
})
export function readConfig(env: NodeJS.ProcessEnv) { return schema.parse(env) }
export type Config = ReturnType<typeof readConfig>
