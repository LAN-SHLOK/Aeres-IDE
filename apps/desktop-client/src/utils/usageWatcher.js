import { useStore } from '../store.js'

// Warns when an AI model is near its daily limit (80 percent) and when it is used up.
// Each warning is shown once per model and day, so it does not nag.

const today = () => new Date().toISOString().slice(0, 10)
const seenKey = () => `aeres-usage-warned-${today()}`

function alreadyWarned(id) {
  try {
    const seen = JSON.parse(localStorage.getItem(seenKey()) || '[]')
    if (seen.includes(id)) return true
    localStorage.setItem(seenKey(), JSON.stringify([...seen, id]))
  } catch { /* storage full or blocked: warn anyway */ }
  return false
}

export function usageMessage(model) {
  const pct = model.percent_used != null ? `${Math.round(model.percent_used)} percent` : null
  if (model.state === 'reached') {
    return `${model.model} is used up for now. Aeres switches to the smaller model when it can. You can also pick another model in Settings, AI.`
  }
  return `Heads up: ${model.model} has used ${pct || 'most'} of today's limit. See Settings, Profile and AI usage.`
}

let timer = null
let checking = false

export async function checkUsage() {
  if (checking || !window.electron?.usage?.state) return
  checking = true
  try {
    const result = await window.electron.usage.state()
    for (const model of result?.models || []) {
      if (model.state !== 'near' && model.state !== 'reached') continue
      if (alreadyWarned(`${model.state}|${model.provider}|${model.model}`)) continue
      useStore.getState().showToast(usageMessage(model), model.state === 'reached' ? 'error' : 'info')
      break // one message at a time
    }
  } catch { /* the backend is not ready yet: try again later */ }
  finally { checking = false }
}

/** Starts the checks: after every AI answer and once a minute. Returns a stop function. */
export function startUsageWatcher() {
  if (timer) return () => {}
  timer = setInterval(checkUsage, 60000)
  let count = (useStore.getState().chatMessages?.length || 0) + (useStore.getState().agentMessages?.length || 0)
  const unsubscribe = useStore.subscribe((s) => {
    const next = (s.chatMessages?.length || 0) + (s.agentMessages?.length || 0)
    if (next !== count) {
      count = next
      setTimeout(checkUsage, 1500)
    }
  })
  setTimeout(checkUsage, 5000)
  return () => { clearInterval(timer); timer = null; unsubscribe() }
}
