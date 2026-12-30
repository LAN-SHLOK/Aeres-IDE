import { motion } from 'framer-motion'
import Navbar from '../components/Navbar.jsx'
import Footer from '../components/Footer.jsx'

export default function Security() {
  return (
    <div className="min-h-screen bg-[#09090e] text-white font-sans selection:bg-[#ff8ba7] selection:text-black flex flex-col">
      <Navbar />
      
      <main className="flex-1 pt-32 pb-24 px-6 md:px-12 max-w-[800px] mx-auto w-full">
        <motion.div
          initial={{ opacity: 0, y: 20 }}
          animate={{ opacity: 1, y: 0 }}
        >
          <h1 className="text-4xl md:text-6xl font-black font-display tracking-tight mb-6">
            Security Model
          </h1>
          <div className="text-white/40 text-sm font-bold font-mono tracking-widest uppercase mb-12">
            Aeres IDE Architecture
          </div>

          <div className="prose prose-invert prose-p:text-white/70 prose-p:font-semibold prose-p:leading-relaxed prose-headings:font-display prose-headings:font-black prose-a:text-[#2dd4bf] max-w-none">
            <h2 className="text-2xl mt-12 mb-6">1. Local backend</h2>
            <p>
              The Python backend listens only on <code>127.0.0.1</code>. Each time the app starts it creates a new secret, and the backend refuses requests that do not carry it. Requests from web pages are refused as well.
            </p>

            <h2 className="text-2xl mt-12 mb-6">2. Keys and login</h2>
            <p>
              Your AI key, Git token and login are kept in the Windows Credential Manager. If you run the backend from source, keys in its <code>.env</code> or <code>config.env</code> file are plain text, so protect those files yourself.
            </p>

            <h2 className="text-2xl mt-12 mb-6">3. What leaves your computer</h2>
            <p>
              AI features send your question and the related code to the AI service you chose. Dependency Radar sends package names and versions to npm, PyPI and OSV. Sign-in uses Clerk. We do not collect usage data.
            </p>

            <h2 className="text-2xl mt-12 mb-6">4. The AI agent</h2>
            <p>
              The agent shows you each file edit and each terminal command, and waits for your approval before doing it. It can read files only inside the open project.
            </p>

            <h2 className="text-2xl mt-12 mb-6">5. Things to be careful with</h2>
            <p>
              Aeres IDE is not a sandbox. The terminal, the Run button, the debugger and extensions run with your own Windows permissions, so open only projects you trust. Extensions ask for permission before they run for the first time.
            </p>

            <h2 className="text-2xl mt-12 mb-6">6. Report a problem</h2>
            <p>
              Please report security problems privately through the Security tab of our GitHub repository, not in a public issue.
            </p>
          </div>
        </motion.div>
      </main>

      <Footer />
    </div>
  )
}
