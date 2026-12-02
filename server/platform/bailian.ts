import { createOpenAICompatible } from '@ai-sdk/openai-compatible'
import type { Config } from '../config.js'

/** Shared transport only. Each feature owns its prompts, tools and output contracts. */
export function createBailianModel(config: Config, fetch?: typeof globalThis.fetch, supportsStructuredOutputs = false) {
  if (!config.BAILIAN_API_KEY) throw new Error('Live mode requires BAILIAN_API_KEY')
  return createOpenAICompatible({
    name: 'bailian',
    apiKey: config.BAILIAN_API_KEY,
    baseURL: config.BAILIAN_BASE_URL,
    fetch,
    supportsStructuredOutputs,
    transformRequestBody: (body) => ({ ...body, enable_thinking: false })
  })(config.BAILIAN_MODEL)
}
