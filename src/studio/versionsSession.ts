import { useCallback, useEffect, useRef, useState } from 'react'
import type { RestoreVersionResult, SaveVersionResult, VersionsView } from '../../sidecar/src/protocol'
import { sidecar } from './api'

export type VersionsContextInput = {
  project: string | null
  hasModel: boolean
  running: boolean
  engineDown: boolean
  engineReadyTick: number
  filesFingerprint: string
  pushed: VersionsView | null
}

function isVersionsView(value: unknown): value is VersionsView {
  return typeof value === 'object' && value !== null && Array.isArray((value as VersionsView).versions)
}

function isSaveResult(value: unknown): value is SaveVersionResult {
  return typeof value === 'object' && value !== null && typeof (value as SaveVersionResult).ok === 'boolean'
}

function isRestoreResult(value: unknown): value is RestoreVersionResult {
  return typeof value === 'object' && value !== null && typeof (value as RestoreVersionResult).ok === 'boolean'
}

export function useVersionsSession(
  input: VersionsContextInput,
  callbacks: {
    onRefreshFiles: () => void
    onRefreshStatus: () => void
    /** Builds a size change that still waits. Going back then keeps it as a version, and no rebuild lands after. */
    settleSizes: () => Promise<unknown> | undefined
  },
) {
  const callbacksRef = useRef(callbacks)
  callbacksRef.current = callbacks

  const [view, setView] = useState<VersionsView | null>(null)
  const [compareOpen, setCompareOpen] = useState(false)
  const [saving, setSaving] = useState(false)
  const [restoring, setRestoring] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const reqToken = useRef(0)
  const activeProject = useRef<string | null>(null)

  const refresh = useCallback((project: string) => {
    const token = ++reqToken.current
    void sidecar('versions.list', { project }).then(
      (res) => {
        if (token !== reqToken.current || activeProject.current !== project) return
        if (isVersionsView(res)) setView(res)
      },
      () => {},
    )
  }, [])

  // Reset on project switch.
  useEffect(() => {
    activeProject.current = input.project
    reqToken.current += 1
    setView(null)
    setCompareOpen(false)
    setSaving(false)
    setRestoring(false)
    setError(null)
    if (input.project && !input.engineDown) {
      refresh(input.project)
    }
  }, [input.project, refresh])

  // Refresh when engine restarts, turn finishes, model appears, or files change.
  useEffect(() => {
    if (!input.project || input.engineDown || input.running) return
    refresh(input.project)
  }, [input.project, input.hasModel, input.running, input.engineDown, input.engineReadyTick, input.filesFingerprint, refresh])

  // Close compare automatically if a chat turn starts.
  useEffect(() => {
    if (input.running && compareOpen) setCompareOpen(false)
  }, [input.running, compareOpen])

  // Absorb live sidecar `versions` events for this project.
  useEffect(() => {
    if (input.pushed && input.pushed.project === input.project) {
      setView(input.pushed)
    }
  }, [input.pushed, input.project])

  // Close compare if versions drops below 2.
  useEffect(() => {
    if (compareOpen && (view?.versions.length ?? 0) < 2) setCompareOpen(false)
  }, [compareOpen, view?.versions.length])

  const save = useCallback(
    async (options: { source?: 'sizes' | 'auto'; label?: string } = {}): Promise<SaveVersionResult | null> => {
      const project = activeProject.current
      if (!project || saving || restoring || input.running || input.engineDown) return null
      setSaving(true)
      setError(null)
      try {
        const res = await sidecar('versions.save', { project, ...options })
        if (activeProject.current !== project) return null
        if (!isSaveResult(res)) {
          setError('Could not save this version.')
          return null
        }
        if (res.ok) {
          setView(res.view)
          return res
        }
        setError(res.reason)
        return res
      } catch (err) {
        if (activeProject.current === project) {
          setError(err instanceof Error ? err.message : String(err))
        }
        return null
      } finally {
        if (activeProject.current === project) setSaving(false)
      }
    },
    [saving, restoring, input.running, input.engineDown],
  )

  const restore = useCallback(
    async (version: number): Promise<RestoreVersionResult | null> => {
      const project = activeProject.current
      if (!project || saving || restoring || input.running || input.engineDown) return null
      setRestoring(true)
      setError(null)
      try {
        await callbacksRef.current.settleSizes()
        if (activeProject.current !== project) return null
        const res = await sidecar('versions.restore', { project, version })
        if (activeProject.current !== project) return null
        if (!isRestoreResult(res)) {
          setError('Could not go back to that version.')
          return null
        }
        if (res.ok) {
          setView(res.view)
          setCompareOpen(false)
          callbacksRef.current.onRefreshFiles()
          callbacksRef.current.onRefreshStatus()
          return res
        }
        setError(res.reason)
        return res
      } catch (err) {
        if (activeProject.current === project) {
          setError(err instanceof Error ? err.message : String(err))
        }
        return null
      } finally {
        if (activeProject.current === project) setRestoring(false)
      }
    },
    [saving, restoring, input.running, input.engineDown],
  )

  return {
    view,
    compareOpen,
    openCompare: useCallback(() => {
      setError(null)
      setCompareOpen(true)
    }, []),
    closeCompare: useCallback(() => {
      setError(null)
      setCompareOpen(false)
    }, []),
    toggleCompare: useCallback(() => {
      setError(null)
      setCompareOpen((open) => !open)
    }, []),
    saving,
    restoring,
    error,
    clearError: useCallback(() => setError(null), []),
    save,
    restore,
  }
}
