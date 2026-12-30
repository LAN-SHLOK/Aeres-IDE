import { useStore } from '../../store.js'
import { providerOf } from '../../utils/aiProviders.js'

/** Shown when the AI provider refuses requests because its limit is used up. */
export default function RateLimitModal({ onClose }) {
  const provider = providerOf(useStore((s) => s.editorSettings.ai))

  const openSettings = () => {
    onClose()
    document.dispatchEvent(new CustomEvent('aeres:open-settings', { detail: { category: 'chat' } }))
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/85 backdrop-blur-md animate-fade-in">
      <div className="w-[460px] bg-[#130f26] border-4 border-black rounded-[2rem] overflow-hidden shadow-[2px_2px_0px_#000]">
        <div className="p-8 flex flex-col items-center text-center">
          <h2 className="text-xl font-black text-white mb-3 uppercase tracking-wide">AI limit reached</h2>
          <p className="text-slate-300 text-xs max-w-sm mb-6 leading-relaxed">
            {provider.name} limits how much one key can be used, and that limit is reached for now. Wait a few minutes, or choose another model or provider in Settings.
          </p>
          <div className="flex gap-4 w-full">
              <button
                onClick={openSettings}
                className="flex-1 py-3 bg-[#ff8ba7] text-black font-black uppercase text-xs rounded-xl border-2 border-black"
              >
                Open settings
              </button>
            <button
              onClick={onClose}
              className="flex-1 py-3 bg-[#1c1735] hover:bg-slate-800 text-slate-300 font-black uppercase text-xs rounded-xl border-2 border-black"
            >
              Close
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}
