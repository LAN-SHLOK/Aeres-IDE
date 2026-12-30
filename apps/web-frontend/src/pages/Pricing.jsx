import { motion } from 'framer-motion'
import Navbar from '../components/Navbar.jsx'
import Footer from '../components/Footer.jsx'
import SmartDownload from '../components/SmartDownload.jsx'

const FEATURES = [
  'Code editor, terminal and Git',
  'AI chat, agent and Modernize with your own key',
  'Python debugging',
  'Health scan and Dependency Radar',
  'Open source under the MIT License',
]

export default function Pricing() {
  return (
    <div className="min-h-screen bg-[#09090e] font-body text-[#fffdf9] selection:bg-purple-500/20 selection:text-purple-300">
      <Navbar />
      
      <section className="relative pt-40 pb-32 px-6 md:px-10 overflow-hidden max-w-[1400px] mx-auto">
        

        
        <div className="text-center mb-24 relative z-10 font-display">
          <span className="inline-flex items-center gap-1.5 px-6 py-2.5 rounded-full text-[10px] font-black tracking-widest uppercase text-black bg-[#fae3d9] border-[3px] border-black shadow-[4px_4px_0px_#000000] mb-8 font-mono">
            menu_pricing.json
          </span>
          <motion.h1 
            initial={{ opacity: 0, y: 20 }}
            animate={{ opacity: 1, y: 0 }}
            className="font-display text-[clamp(2.5rem,6vw,5rem)] font-extrabold tracking-tight leading-[0.9] text-white"
          >
            Free and <br/><span className="text-black bg-[#ff8ba7] px-6 py-2.5 inline-block rounded-full italic font-bold mt-2">open source.</span>
          </motion.h1>
          <motion.p 
            initial={{ opacity: 0, y: 20 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ delay: 0.1 }}
            className="text-[#fffdf9]/70 text-base max-w-[540px] mx-auto leading-relaxed font-sans font-semibold mt-6"
          >
            Aeres IDE costs nothing and there are no paid plans. AI features use your own account at an AI service such as Groq, Anthropic or OpenAI, which has its own limits and prices. With Ollama, AI on your own PC is free.
          </motion.p>
        </div>

        <div className="max-w-[440px] mx-auto relative z-10 border-[3px] border-black rounded-[2rem] bg-[#13141f] overflow-hidden">
          <div className="bg-[#ff8ba7] border-b-[3px] border-black px-5 py-3 font-display">
            <span className="text-xs font-black uppercase text-black tracking-wide">Aeres IDE</span>
          </div>
          <div className="p-8">
            <div className="mb-8 font-display text-[3.5rem] font-bold tracking-tight text-white leading-none">Free</div>
            <ul className="space-y-4 mb-10 list-none p-0">
              {FEATURES.map((feature) => (
                <li key={feature} className="flex items-center gap-3 text-xs text-white/80 font-sans font-bold">
                  <span aria-hidden="true" className="w-4 h-4 rounded-full flex items-center justify-center font-black shrink-0 text-[8px] bg-[#09090e] text-[#ff8ba7]">✓</span>
                  {feature}
                </li>
              ))}
            </ul>
            <SmartDownload className="w-full px-8 py-4 rounded-full text-xs font-black uppercase tracking-wider transition-all border-[3px] border-black bg-[#ff8ba7] text-black hover:bg-[#ff7a9b]" />
          </div>
        </div>
      </section>

      <Footer />
    </div>
  )
}

