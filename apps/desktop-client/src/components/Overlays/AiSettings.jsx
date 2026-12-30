import { useEffect, useState } from 'react'
import { useStore } from '../../store.js'
import { AI_PROVIDERS, providerOf } from '../../utils/aiProviders.js'

const field = 'w-full max-w-sm bg-aeres-raised text-white border border-aeres-border focus:border-aeres-accent rounded px-2 py-1.5 text-xs outline-none'
const button = 'rounded bg-aeres-raised px-3 py-1.5 text-xs text-white hover:bg-[#4c4c4c] disabled:opacity-50'

/** Provider, key and models. Everything is saved at once. */
export default function AiSettings() {
  const ai = useStore((s) => s.editorSettings.ai)
  const setAi = useStore((s) => s.setAi)
  const provider = providerOf(ai)
  const own = ai?.options?.[provider.id] || {}
  const [key, setKey] = useState('')
  const [models, setModels] = useState([])
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState(null)

  useEffect(() => {
    setKey(window.electron?.ai?.getKey(provider.id) || '')
    setModels([])
    setResult(null)
  }, [provider.id])

  const setOption = (name, value) => {
    setResult(null)
    setAi({ ...ai, provider: provider.id, options: { ...ai?.options, [provider.id]: { ...own, [name]: value } } })
  }

  const check = async (action, done) => {
    setBusy(true)
    setResult(null)
    try {
      setResult({ ok: true, text: done(await action()) })
    } catch (err) {
      setResult({ text: err?.message || String(err) })
    } finally {
      setBusy(false)
    }
  }

  const modelField = (name, label, hint) => (
    <label className="block">
      <span className="mb-1 block text-xs text-aeres-text">{label}</span>
      <input className={field} list="ai-models" value={own[name] || ''} placeholder={hint} spellCheck={false} onChange={(e) => setOption(name, e.target.value)} />
    </label>
  )

  return (
    <div className="space-y-4 text-left">
      <label className="block">
        <span className="mb-1 block text-xs text-aeres-text">AI provider</span>
        <select className={field} value={provider.id} onChange={(e) => setAi({ ...ai, provider: e.target.value })}>
          {AI_PROVIDERS.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
        </select>
        <span className="mt-1 block max-w-md text-[12px] leading-relaxed text-aeres-muted">{provider.note}</span>
      </label>

      {provider.editUrl && (
        <label className="block">
          <span className="mb-1 block text-xs text-aeres-text">Address</span>
          <input className={field} value={own.url ?? provider.url} placeholder="https://.../v1" spellCheck={false} onChange={(e) => setOption('url', e.target.value)} />
        </label>
      )}

      {!provider.noKey && (
        <label className="block">
          <span className="mb-1 block text-xs text-aeres-text">API key</span>
          <input
            type="password" className={field} value={key} autoComplete="off"
            onChange={(e) => { setKey(e.target.value); setResult(null); window.electron?.ai?.setKey(provider.id, e.target.value.trim()) }}
          />
          <span className="mt-1 block text-[12px] text-aeres-muted">
            Kept in the password store of your system, and sent only to this provider.{' '}
            {provider.keyPage && <button type="button" className="text-[#4daafc] hover:underline" onClick={() => window.electron?.fs?.openExternal(provider.keyPage)}>Get a key</button>}
          </span>
        </label>
      )}

      {modelField('model', 'Model', provider.id === 'groq' ? 'openai/gpt-oss-120b (standard)' : 'Load the list, then pick one')}
      {modelField('fastModel', 'Fast model for short jobs (optional)', provider.id === 'groq' ? 'openai/gpt-oss-20b (standard)' : 'Same as above')}
      <datalist id="ai-models">{models.map((m) => <option key={m} value={m} />)}</datalist>

      <div className="flex gap-2">
        <button type="button" className={button} disabled={busy} onClick={() => check(() => window.electron.ai.models(), (res) => {
          setModels(res.models)
          return `${res.models.length} models found. Click in the Model box to pick one.`
        })}>Load model list</button>
        <button type="button" className={button} disabled={busy} onClick={() => check(() => window.electron.ai.test(), (res) => `It works. ${res.model} answered.`)}>Test</button>
      </div>
      <div role="status" className={`text-xs leading-relaxed ${result?.ok ? 'text-green-400' : 'text-red-400'}`}>
        {busy ? <span className="text-aeres-muted">Asking {provider.name}...</span> : result?.text}
      </div>
    </div>
  )
}
