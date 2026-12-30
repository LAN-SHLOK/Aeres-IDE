import { Bot } from 'lucide-react'
import AiSettings from './AiSettings.jsx'

/** First start: choose the AI. The rest of the IDE also works without one. */
export default function OnboardingModal({ onComplete }) {
  return (
    <div className="fixed inset-0 z-[9999] flex items-center justify-center bg-black/60 p-6 backdrop-blur-sm">
      <div role="dialog" aria-label="Welcome to Aeres IDE" className="max-h-full w-full max-w-xl overflow-y-auto rounded-2xl border border-pink-500/20 bg-[#1e1e2e] shadow-2xl">
        <div className="flex items-center gap-5 border-b border-pink-500/10 bg-gradient-to-r from-pink-500/20 to-purple-500/20 p-6">
          <div className="flex h-14 w-14 shrink-0 items-center justify-center rounded-2xl bg-gradient-to-br from-pink-400 to-purple-500">
            <Bot className="h-7 w-7 text-white" />
          </div>
          <div>
            <h2 className="mb-1 text-xl font-bold text-white">Welcome to Aeres IDE</h2>
            <p className="text-sm text-pink-100/70">Choose the AI for chat, agent and code suggestions. You can change it later in Settings.</p>
          </div>
        </div>
        <div className="p-6"><AiSettings /></div>
        <div className="flex items-center justify-end gap-3 border-t border-pink-500/10 p-6">
          <button type="button" onClick={onComplete} className="px-4 py-2.5 text-sm text-pink-100/70 hover:text-white">Skip, I do not need AI now</button>
          <button type="button" onClick={onComplete} className="rounded-xl bg-gradient-to-r from-pink-500 to-purple-500 px-6 py-2.5 text-sm font-semibold text-white">Start coding</button>
        </div>
      </div>
    </div>
  )
}
