import type { Model } from '../lib/api'

export const taskNames = {
  guide: 'Documentation review',
  setup: 'Getting started',
  usage: 'Product instructions',
  troubleshooting: 'Troubleshooting',
  navigation: 'Navigation',
} satisfies Record<Model<'HostedReview'>['reader_task'], string>

export const modelNames = {
  llama: 'Llama',
  gemma: 'Gemma',
  openai: 'OpenAI',
  anthropic: 'Anthropic',
  gemini: 'Google Gemini',
} satisfies Record<Model<'HostedReview'>['model_id'], string>

export const providerCost = (micro: number) =>
  new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 6 }).format(micro / 1e6)
