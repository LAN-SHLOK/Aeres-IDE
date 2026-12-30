import AiSettings from './AiSettings.jsx'

/** First start: choose the AI. The rest of the IDE also works without one. */
export default function OnboardingModal({ onComplete }) {
  return (
    <div className="fixed inset-0 z-[9999] flex items-center justify-center bg-black/60 p-6">
      <div role="dialog" aria-modal="true" aria-labelledby="onboarding-title" className="aeres-ink-card max-h-full w-full max-w-xl overflow-y-auto bg-aeres-surface">
        <div className="flex items-center gap-4 border-b-2 border-aeres-ink bg-aeres-pink px-6 py-4 text-black">
          <img src="/logo.png" alt="" width="44" height="44" />
          <div>
            <h2 id="onboarding-title" className="font-display mb-0.5 text-[20px] font-bold">Welcome to Aeres</h2>
            <p className="text-[14px] font-medium">Choose the AI for chat, the agent and code suggestions. You can change it later in Settings.</p>
          </div>
        </div>
        <div className="p-6"><AiSettings /></div>
        <div className="flex items-center justify-end gap-3 border-t-2 border-dashed border-aeres-border px-6 py-4">
          <button type="button" onClick={onComplete} className="aeres-btn-quiet">Skip, no AI for now</button>
          <button type="button" onClick={onComplete} className="btn-aeres bg-aeres-violet min-h-[36px] px-5 text-[14px]">Start coding</button>
        </div>
      </div>
    </div>
  )
}
