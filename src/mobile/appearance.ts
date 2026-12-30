import { useLayoutEffect, useState } from 'react'
import { local } from '../storage'
import { useTheme, type Theme } from '../studio/theme'

type Choice = Theme | 'system'
const key = 'materialize-3d.theme'

function saved(): Choice {
  const choice = local.get(key)
  return choice === 'dark' || choice === 'system' ? choice : 'light'
}

declare global {
  interface Window {
    webkit?: { messageHandlers?: { appearance?: { postMessage: (choice: Choice) => void } } }
  }
}

/** The viewer needs the resolved colors. UIKit needs the choice itself so Match releases the window override. */
export function useAppearance(demo: boolean) {
  const [preference, setPreference] = useState(saved)
  const [sample, setSample] = useState<Choice | null>(null)
  const choice = demo && sample ? sample : preference
  useLayoutEffect(() => {
    if (!demo) setSample(null)
  }, [demo])
  useLayoutEffect(() => {
    const native = () => window.webkit?.messageHandlers?.appearance?.postMessage(choice)
    native()
    window.addEventListener('appearance-ready', native)
    const media = choice === 'system' ? window.matchMedia('(prefers-color-scheme: dark)') : null
    const apply = () => {
      const theme = choice === 'system' ? (media?.matches ? 'dark' : 'light') : choice
      document.documentElement.dataset.theme = theme
      useTheme.setState({ theme })
    }
    apply()
    media?.addEventListener('change', apply)
    return () => {
      window.removeEventListener('appearance-ready', native)
      media?.removeEventListener('change', apply)
    }
  }, [choice])
  function choose(value: Choice) {
    if (demo) return setSample(value)
    local.set(key, value)
    setPreference(value)
  }
  return { choice, choose }
}

export type Appearance = ReturnType<typeof useAppearance>
