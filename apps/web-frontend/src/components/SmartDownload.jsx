import { useUser } from '@clerk/clerk-react'
import { useCallback, useEffect, useRef, useState } from 'react'
import useOSDetection from '../hooks/useOSDetection.js'
import { redirectToAuthForDownload } from '../utils/authRedirect.js'

const REPO = import.meta.env.VITE_GITHUB_REPO || 'LAN-SHLOK/Aeres-IDE'

// v0.1.1 was packaged with private keys inside, so it is never offered
const WITHDRAWN = ['v0.1.1']

/** Find the Windows installer of the newest release. Returns null when there is none. */
async function findInstaller() {
  const res = await fetch(`https://api.github.com/repos/${REPO}/releases?per_page=10`)
  if (!res.ok) throw new Error(`GitHub answered ${res.status}`)
  for (const release of await res.json()) {
    if (release.draft || release.prerelease || WITHDRAWN.includes(release.tag_name)) continue
    const file = release.assets.find((a) => a.name.endsWith('.exe')) || release.assets.find((a) => a.name.endsWith('.msi'))
    if (file) return file.browser_download_url
  }
  return null
}

export default function SmartDownload({ className = '', large = false, autoStart = false }) {
  const { isSignedIn, isLoaded } = useUser()
  const os = useOSDetection()
  const [downloading, setDownloading] = useState(false)
  const [done, setDone] = useState(false)
  const [message, setMessage] = useState('')
  const autoFired = useRef(false)

  const runDownload = useCallback(async () => {
    setMessage('')
    setDownloading(true)
    try {
      const url = await findInstaller()
      if (url) {
        window.location.assign(url)
        setDone(true)
      } else {
        setMessage('There is no installer to download yet. Please check back soon.')
      }
    } catch {
      setMessage('Could not reach GitHub. Check your connection and try again.')
    } finally {
      setDownloading(false)
    }
  }, [])

  useEffect(() => {
    if (!autoStart || !isLoaded || !isSignedIn || autoFired.current) return
    autoFired.current = true
    const t = window.setTimeout(() => runDownload(), 200)
    return () => window.clearTimeout(t)
  }, [autoStart, isLoaded, isSignedIn, runDownload])

  const handleClick = () => {
    if (!isLoaded) return
    if (!isSignedIn) {
      redirectToAuthForDownload()
      return
    }
    runDownload()
  }

  const notWindows = os === 'mac' || os === 'linux'

  // 1. Beautiful Isometric 3D coffee-block loader for loading states
  if (!isLoaded) {
    return (
      <div className="flex items-center gap-5.5 font-display text-xs font-black uppercase text-black py-4">
        <div className="isometric-loader">
          <div className="isometric-cube">
            <div className="isometric-face face-top" />
            <div className="isometric-face face-left" />
            <div className="isometric-face face-right" />
          </div>
        </div>
        <span>Provisioning Downloader...</span>
      </div>
    )
  }

  // 2. Direct button rendering - resolving nested styling layout bug
  return (
    <div className="flex flex-col items-center">
      <button
        type="button"
        className={`${className} ${
          downloading ? 'opacity-85 translate-y-0.5 shadow-none' : ''
        }`}
        onClick={handleClick}
        disabled={downloading}
      >
        {downloading ? (
          <span className="flex items-center gap-2">
            <svg className="animate-spin -ml-1 mr-2 h-4 w-4 text-black" fill="none" viewBox="0 0 24 24">
              <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
              <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z" />
            </svg>
            Starting Download...
          </span>
        ) : 'Download for Windows'}
      </button>

      {done && isSignedIn && (
        <p className="mt-4 text-xs font-sans font-bold text-white/70">
          <span className="text-emerald-400 font-extrabold">Download started.</span> After installing, choose Login via Browser inside Aeres IDE.
        </p>
      )}

      {(message || notWindows) && (
        <p role="status" className="mt-4 text-xs font-sans font-bold text-white/70">
          {message || 'Aeres IDE is available for Windows only for now.'}
        </p>
      )}
    </div>
  )
}

