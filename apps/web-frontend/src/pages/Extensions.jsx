import { motion } from 'framer-motion'
import Navbar from '../components/Navbar.jsx'
import Footer from '../components/Footer.jsx'

export default function Extensions() {
  // Same list as apps/python-backend/app/data/marketplace.json
  const extensions = [
    { title: 'Docker', color: 'bg-[#2dd4bf]', desc: 'Generate a Dockerfile and .dockerignore for Node.js or Python projects.' },
    { title: 'Tailwind CSS', color: 'bg-[#c084fc]', desc: 'Generate a Tailwind CSS v3 config for your project.' },
    { title: 'Vim Mode', color: 'bg-[#ff8ba7]', desc: 'Vim keybindings in the code editor.' },
    { title: 'Git Blame', color: 'bg-[#fef08a]', desc: 'Show who last changed the current line.' },
    { title: 'Trim Whitespace', color: 'bg-[#2dd4bf]', desc: 'Remove trailing whitespace when you save with Ctrl+S.' },
  ]

  return (
    <div className="min-h-screen bg-[#09090e] text-white font-sans selection:bg-[#ff8ba7] selection:text-black flex flex-col">
      <Navbar />
      
      <main className="flex-1 pt-32 pb-24 px-6 md:px-12 max-w-[1200px] mx-auto w-full">
        <motion.div
          initial={{ opacity: 0, y: 20 }}
          animate={{ opacity: 1, y: 0 }}
          className="text-center mb-16"
        >
          <h1 className="text-4xl md:text-6xl font-black font-display tracking-tight mb-6">
            Extensions
          </h1>
          <p className="text-white/60 text-lg md:text-xl font-bold max-w-2xl mx-auto leading-relaxed">
            These extensions come with Aeres IDE. Turn them on in the Extensions panel (Ctrl+Shift+X).
          </p>
        </motion.div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-8">
          {extensions.map((ext, i) => (
            <motion.div 
              key={i}
              initial={{ opacity: 0, y: 20 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ delay: i * 0.1 }}
              className="bg-[#13141f] border border-white/10 rounded-3xl p-8 shadow-[4px_4px_0px_#000000] relative overflow-hidden"
            >
              <div className="flex items-start justify-between mb-6">
                <div className="flex items-center gap-4">
                  <div className={`w-12 h-12 rounded-2xl ${ext.color} flex items-center justify-center border-2 border-black`}>
                    <svg className="w-6 h-6 text-black" fill="none" stroke="currentColor" strokeWidth="2.5" viewBox="0 0 24 24">
                      <path strokeLinecap="round" strokeLinejoin="round" d="M13 10V3L4 14h7v7l9-11h-7z" />
                    </svg>
                  </div>
                  <div>
                    <h3 className="text-xl font-black font-display text-white">{ext.title}</h3>
                  </div>
                </div>
              </div>
              <p className="text-white/70 text-sm font-semibold leading-relaxed">
                {ext.desc}
              </p>
            </motion.div>
          ))}
        </div>
      </main>

      <Footer />
    </div>
  )
}
