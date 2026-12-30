/** AI services that can be used. All of them understand the same chat format. */
export const AI_PROVIDERS = [
  { id: 'groq', name: 'Groq', note: 'Free key available. Very fast, with a low limit per minute.', keyPage: 'https://console.groq.com/keys' },
  { id: 'anthropic', name: 'Anthropic (Claude)', url: 'https://api.anthropic.com/v1', note: 'Paid. Strong at long coding tasks.', keyPage: 'https://platform.claude.com/settings/keys' },
  { id: 'openai', name: 'OpenAI', url: 'https://api.openai.com/v1', note: 'Paid.', keyPage: 'https://platform.openai.com/api-keys' },
  { id: 'google', name: 'Google Gemini', url: 'https://generativelanguage.googleapis.com/v1beta/openai', note: 'Free and paid keys.', keyPage: 'https://aistudio.google.com/app/apikey' },
  { id: 'openrouter', name: 'OpenRouter', url: 'https://openrouter.ai/api/v1', note: 'One key for models of many companies.', keyPage: 'https://openrouter.ai/keys' },
  { id: 'ollama', name: 'Ollama (on this computer)', url: 'http://localhost:11434/v1', noKey: true, editUrl: true, note: 'Free, and your code stays on this computer. Choose a model that supports tools, and give it a large context (num_ctx of 32000 or more), or the agent forgets its task.' },
  { id: 'custom', name: 'Other service', url: '', editUrl: true, note: 'Any service with an OpenAI-compatible address.' },
]

export const providerOf = (ai) => AI_PROVIDERS.find((p) => p.id === ai?.provider) || AI_PROVIDERS[0]

/** Headers that tell the backend which AI to use. `keys` is { providerId: key }. */
export function aiHeaders(ai, keys) {
  const provider = providerOf(ai)
  const own = ai?.options?.[provider.id] || {}
  const values = {
    key: keys[provider.id],
    model: own.model,
    'fast-model': own.fastModel,
    ...(provider.id !== 'groq' && { name: provider.name, url: own.url || provider.url || 'missing' }),
  }
  return Object.fromEntries(Object.entries(values).filter(([, v]) => v).map(([k, v]) => [`x-ai-${k}`, encodeURIComponent(v.trim())]))
}
