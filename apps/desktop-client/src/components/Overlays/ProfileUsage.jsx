import { AVATARS, Avatar, avatarFor } from '../../utils/avatars.jsx'
import { useCallback, useEffect, useMemo, useState } from 'react'
import { useStore } from '../../store.js'

// One pastel per model; bars always have an ink edge, so they are told apart by more than colour
const MODEL_COLORS = ['#d8b4fe', '#ffb3c1', '#a7f3d0', '#fde68a', '#bae6fd', '#fca5a5']
const STATE_TEXT = { ok: 'Fine', near: 'Near the limit', reached: 'Used up' }
const STATE_FILL = { ok: '#a7f3d0', near: '#fde68a', reached: '#fca5a5' }

const fmt = (n) => (n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${(n / 1e3).toFixed(1)}k` : String(n ?? 0))
const keyOf = (m) => `${m.provider}|${m.model}`
const shortDay = (iso) => {
  const d = new Date(`${iso}T00:00:00`)
  return `${d.getDate()}/${d.getMonth() + 1}`
}

function waitText(seconds) {
  if (!seconds && seconds !== 0) return null
  if (seconds < 90) return `${Math.ceil(seconds)} seconds`
  if (seconds < 5400) return `${Math.ceil(seconds / 60)} minutes`
  return `${Math.round(seconds / 3600)} hours`
}

/** Daily bars, stacked by model, for the last days. Below it the same numbers as a table. */
function UsageChart({ days, models, metric }) {
  const byDay = useMemo(() => {
    const map = new Map()
    for (const row of days) {
      if (!map.has(row.day)) map.set(row.day, {})
      map.get(row.day)[keyOf(row)] = metric === 'tokens' ? row.total_tokens : row.requests
    }
    return [...map.entries()].sort(([a], [b]) => a.localeCompare(b))
  }, [days, metric])

  if (byDay.length === 0) return <p className="text-[13px] text-aeres-muted">No AI use counted yet. Ask Aeres something and come back.</p>

  const max = Math.max(1, ...byDay.map(([, v]) => Object.values(v).reduce((a, b) => a + b, 0)))
  const W = 640, H = 200, pad = { l: 44, b: 26, t: 10, r: 8 }
  const bw = Math.max(6, Math.min(36, (W - pad.l - pad.r) / byDay.length - 6))
  const step = (W - pad.l - pad.r) / byDay.length
  const y = (v) => H - pad.b - (v / max) * (H - pad.b - pad.t)
  const ticks = [0, max / 2, max]

  return (
    <figure>
      <svg viewBox={`0 0 ${W} ${H}`} className="w-full" role="img" aria-label={`${metric === 'tokens' ? 'Tokens' : 'Requests'} per day, last ${byDay.length} days with use`}>
        {ticks.map((t) => (
          <g key={t}>
            <line x1={pad.l} x2={W - pad.r} y1={y(t)} y2={y(t)} stroke="var(--aeres-border)" strokeDasharray="3 4" />
            <text x={pad.l - 6} y={y(t)} textAnchor="end" dominantBaseline="middle" fontSize="11" fill="var(--aeres-muted)">{fmt(Math.round(t))}</text>
          </g>
        ))}
        {byDay.map(([day, values], i) => {
          let top = H - pad.b
          const x = pad.l + i * step + (step - bw) / 2
          return (
            <g key={day}>
              {models.map((m, mi) => {
                const v = values[keyOf(m)] || 0
                if (!v) return null
                const h = (v / max) * (H - pad.b - pad.t)
                top -= h
                return (
                  <rect key={keyOf(m)} x={x} y={top} width={bw} height={Math.max(h, 1)} rx="3" fill={MODEL_COLORS[mi % MODEL_COLORS.length]} stroke="var(--aeres-ink)" strokeWidth="1.5">
                    <title>{`${shortDay(day)}: ${m.model}, ${v.toLocaleString()} ${metric}`}</title>
                  </rect>
                )
              })}
              {(byDay.length <= 16 || i % Math.ceil(byDay.length / 12) === 0) && (
                <text x={x + bw / 2} y={H - 8} textAnchor="middle" fontSize="11" fill="var(--aeres-muted)">{shortDay(day)}</text>
              )}
            </g>
          )
        })}
      </svg>
      <figcaption className="mt-2 flex flex-wrap gap-3 text-[12px] text-aeres-text">
        {models.map((m, i) => (
          <span key={keyOf(m)} className="flex items-center gap-1.5">
            <span className="h-3 w-3 rounded-sm border-2 border-aeres-ink" style={{ background: MODEL_COLORS[i % MODEL_COLORS.length] }} aria-hidden="true" />
            {m.model} <span className="text-aeres-muted">({m.provider})</span>
          </span>
        ))}
      </figcaption>
    </figure>
  )
}

function LimitEditor({ row, onSaved }) {
  const [tokens, setTokens] = useState(row.limit?.daily_tokens ?? '')
  const [requests, setRequests] = useState(row.limit?.daily_requests ?? '')
  const [busy, setBusy] = useState(false)
  const save = async () => {
    setBusy(true)
    try {
      await window.electron?.usage?.setLimit({
        provider: row.provider,
        model: row.model,
        daily_tokens: tokens === '' ? null : Number(tokens),
        daily_requests: requests === '' ? null : Number(requests),
      })
      onSaved()
    } catch (e) {
      useStore.getState().showToast(`The limit was not saved: ${e?.message || e}`, 'error')
    } finally {
      setBusy(false)
    }
  }
  const input = 'h-8 w-32 rounded-lg border-2 border-aeres-ink bg-aeres-bg px-2 text-[13px] font-semibold text-aeres-text'
  return (
    <div className="mt-2 flex flex-wrap items-end gap-3">
      <label className="flex flex-col gap-1 text-[12px] font-semibold text-aeres-muted">
        My daily token limit
        <input type="number" min="0" step="1000" placeholder="No limit" value={tokens} onChange={(e) => setTokens(e.target.value)} className={input} />
      </label>
      <label className="flex flex-col gap-1 text-[12px] font-semibold text-aeres-muted">
        My daily request limit
        <input type="number" min="0" placeholder="No limit" value={requests} onChange={(e) => setRequests(e.target.value)} className={input} />
      </label>
      <button type="button" onClick={save} disabled={busy} className="aeres-btn-quiet disabled:opacity-50">{busy ? 'Saving' : 'Save limit'}</button>
    </div>
  )
}

/** Profile of the signed-in user and how much AI they used, per model */
export default function ProfileUsage() {
  const authStatus = useStore((s) => s.authStatus)
  const ai = useStore((s) => s.editorSettings?.ai)
  const [data, setData] = useState(null)
  const [error, setError] = useState(null)
  const [days, setDays] = useState(14)
  const [metric, setMetric] = useState('tokens')
  const [editing, setEditing] = useState(null)
  const [confirmClear, setConfirmClear] = useState(false)

  const load = useCallback(async () => {
    if (!window.electron?.usage) { setError('Usage is counted only in the Aeres desktop app.'); return }
    try {
      setData(await window.electron.usage.get(days))
      setError(null)
    } catch (e) {
      setError(`Could not load your AI usage: ${e?.message || e}`)
    }
  }, [days])

  useEffect(() => { load() }, [load])

  const models = useMemo(() => data?.totals_by_model || [], [data])
  const totals = useMemo(() => models.reduce((a, m) => ({ tokens: a.tokens + m.total_tokens, requests: a.requests + m.requests }), { tokens: 0, requests: 0 }), [models])
  const email = authStatus?.email || data?.profile

  return (
    <div className="flex max-w-3xl flex-col gap-6">
      {/* Profile card */}
      <section className="aeres-ink-card flex items-center gap-4 bg-aeres-bg p-4" aria-label="Profile">
        <Avatar email={email} size={56} />
        <div className="min-w-0 flex-1">
          <p className="truncate text-[16px] font-bold text-aeres-text">{email && email !== 'local' ? email : 'Not signed in'}</p>
          <p className="text-[13px] text-aeres-muted">
            AI: {ai?.provider || 'groq'}{ai?.options?.[ai?.provider]?.model ? `, ${ai.options[ai.provider].model}` : ''}. Usage is counted on this computer for this account.
          </p>
        </div>
        <div className="text-right">
          <p className="text-[20px] font-bold text-aeres-text">{fmt(totals.tokens)}</p>
          <p className="text-[12px] text-aeres-muted">tokens in {days} days</p>
          <p className="text-[12px] text-aeres-muted">{totals.requests.toLocaleString()} requests</p>
        </div>
      </section>

      <AvatarPicker email={email} />

      {error && <p role="alert" className="text-[13px] font-semibold text-[var(--aeres-danger)]">{error}</p>}

      {/* Today, per model */}
      <section aria-labelledby="usage-today">
        <h4 id="usage-today" className="font-display mb-1 text-[16px] font-bold text-aeres-text">Today</h4>
        <p className="mb-3 text-[13px] text-aeres-muted">You get a message at 80 percent of a limit, and when it is used up. Set your own daily limit, or Aeres uses the numbers your AI service reports.</p>
        {(data?.today_by_model || []).length === 0 && <p className="text-[13px] text-aeres-muted">No AI use today yet.</p>}
        <div className="flex flex-col gap-3">
          {(data?.today_by_model || []).map((row) => {
            const pct = row.percent_used
            const p = row.provider_limit
            return (
              <div key={keyOf(row)} className="aeres-ink-card bg-aeres-surface p-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-[14px] font-bold text-aeres-text">{row.model} <span className="font-medium text-aeres-muted">({row.provider})</span></span>
                  <span className="rounded-md border-2 border-aeres-ink px-2 text-[12px] font-bold text-black" style={{ background: STATE_FILL[row.state] }}>
                    {STATE_TEXT[row.state]}{pct != null ? `: ${Math.round(pct)}%` : ''}
                  </span>
                </div>
                {pct != null && (
                  <div className="mt-2 h-4 overflow-hidden rounded-full border-2 border-aeres-ink bg-aeres-bg" role="progressbar" aria-valuenow={Math.round(pct)} aria-valuemin={0} aria-valuemax={100} aria-label={`${row.model}: ${Math.round(pct)} percent of today's limit`}>
                    <div className="h-full" style={{ width: `${Math.min(100, pct)}%`, background: STATE_FILL[row.state] }} />
                  </div>
                )}
                <p className="mt-2 text-[13px] text-aeres-text">
                  {row.total_tokens.toLocaleString()} tokens, {row.requests} {row.requests === 1 ? 'request' : 'requests'} today
                  {row.estimated_tokens > 0 && <span className="text-aeres-muted"> ({row.estimated_tokens.toLocaleString()} estimated: the service did not report them)</span>}
                  {row.limit_hits > 0 && <span className="text-aeres-muted">. Hit the limit {row.limit_hits} {row.limit_hits === 1 ? 'time' : 'times'}</span>}
                </p>
                {p && (
                  <p className="mt-1 text-[12px] text-aeres-muted">
                    The service says: {p.remaining_requests != null && `${p.remaining_requests.toLocaleString()} of ${p.limit_requests?.toLocaleString()} requests left`}
                    {p.reset_requests_seconds != null && ` (new ones in ${waitText(p.reset_requests_seconds)})`}
                    {p.remaining_tokens != null && `; ${p.remaining_tokens.toLocaleString()} of ${p.limit_tokens?.toLocaleString()} tokens left this minute`}
                  </p>
                )}
                {editing === keyOf(row) ? (
                  <LimitEditor row={row} onSaved={() => { setEditing(null); load() }} />
                ) : (
                  <button type="button" onClick={() => setEditing(keyOf(row))} className="mt-2 text-[13px] font-semibold text-aeres-accent underline underline-offset-2">
                    {row.limit?.daily_tokens || row.limit?.daily_requests ? 'Change my daily limit' : 'Set my daily limit'}
                  </button>
                )}
              </div>
            )
          })}
        </div>
      </section>

      {/* Graph */}
      <section aria-labelledby="usage-graph">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <h4 id="usage-graph" className="font-display text-[16px] font-bold text-aeres-text">Use per day</h4>
          <div className="flex gap-1.5" role="group" aria-label="Graph options">
            {[['tokens', 'Tokens'], ['requests', 'Requests']].map(([id, label]) => (
              <button key={id} type="button" aria-pressed={metric === id} onClick={() => setMetric(id)} className="aeres-sticker h-7 px-3 text-[12px]">{label}</button>
            ))}
            <span className="w-2" />
            {[7, 14, 30, 90].map((n) => (
              <button key={n} type="button" aria-pressed={days === n} onClick={() => setDays(n)} className="aeres-sticker h-7 px-2.5 text-[12px]">{n} days</button>
            ))}
          </div>
        </div>
        <div className="aeres-ink-card bg-aeres-bg p-4">
          <UsageChart days={data?.days || []} models={models} metric={metric} />
        </div>
      </section>

      {/* Totals per model */}
      {models.length > 0 && (
        <section aria-labelledby="usage-models">
          <h4 id="usage-models" className="font-display mb-2 text-[16px] font-bold text-aeres-text">Per model, last {days} days</h4>
          <table className="w-full text-left text-[13px] text-aeres-text">
            <thead>
              <tr className="border-b-2 border-aeres-ink text-[12px] text-aeres-muted">
                <th className="py-1.5 font-semibold">Model</th><th className="py-1.5 font-semibold">Service</th>
                <th className="py-1.5 text-right font-semibold">Tokens</th><th className="py-1.5 text-right font-semibold">Requests</th><th className="py-1.5 text-right font-semibold">Limit hits</th>
              </tr>
            </thead>
            <tbody>
              {models.map((m) => (
                <tr key={keyOf(m)} className="border-b-2 border-dashed border-aeres-border">
                  <td className="py-1.5 font-semibold">{m.model}</td><td className="py-1.5">{m.provider}</td>
                  <td className="py-1.5 text-right">{m.total_tokens.toLocaleString()}</td><td className="py-1.5 text-right">{m.requests.toLocaleString()}</td><td className="py-1.5 text-right">{m.limit_hits}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      )}

      <div className="flex flex-wrap items-center gap-2 text-[13px]">
        <button type="button" onClick={load} className="aeres-btn-quiet">Refresh</button>
        {confirmClear ? (
          <>
            <span className="font-semibold text-aeres-text">Delete the usage history of this account? Your limits stay.</span>
            <button type="button" onClick={async () => { await window.electron?.usage?.clear(); setConfirmClear(false); load() }} className="aeres-btn-quiet">Yes, delete</button>
            <button type="button" onClick={() => setConfirmClear(false)} className="aeres-btn-quiet">Keep it</button>
          </>
        ) : (
          <button type="button" onClick={() => setConfirmClear(true)} className="aeres-btn-quiet">Delete history</button>
        )}
      </div>
    </div>
  )
}

/** Choose the picture shown for this profile in the title bar and here. */
function AvatarPicker({ email }) {
  const profileAvatars = useStore((s) => s.profileAvatars)
  const setProfileAvatar = useStore((s) => s.setProfileAvatar)
  const current = avatarFor(profileAvatars, email)
  return (
    <section aria-labelledby="avatar-pick">
      <h4 id="avatar-pick" className="font-display mb-1 text-[16px] font-bold text-aeres-text">Your avatar</h4>
      <p className="mb-3 text-[13px] text-aeres-muted">Shown in the title bar. Each account on this computer keeps its own.</p>
      <div role="radiogroup" aria-labelledby="avatar-pick" className="flex flex-wrap gap-2">
        {AVATARS.map((a) => {
          const selected = a.id === current
          return (
            <button
              key={a.id}
              type="button"
              role="radio"
              aria-checked={selected}
              title={a.label}
              aria-label={a.label}
              onClick={() => setProfileAvatar(email, a.id)}
              className={`rounded-full p-0.5 transition-transform hover:-translate-y-px ${selected ? 'ring-[3px] ring-aeres-accent ring-offset-2 ring-offset-aeres-bg' : ''}`}
            >
              <Avatar email={email} id={a.id} size={44} />
            </button>
          )
        })}
      </div>
    </section>
  )
}
