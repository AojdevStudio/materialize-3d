import { useEffect, useId, useRef, useState } from 'react'
import type { MobileChat } from '../../sidecar/src/protocol'
import { designCategory, designLabels } from '../studio/sidebarGroups'
import { standingLine, when } from './designs'
import { Icon, ModelIcon } from './icons'
import { remoteUrl } from './remote'
import './DesignShelf.css'

type Start = (button: HTMLButtonElement) => void

export function ShelfSettingsIcon() {
  return (
    <svg width="21" height="21" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z" />
      <circle cx="12" cy="12" r="3" />
    </svg>
  )
}

export function StartBar({ open }: { open: Start }) {
  return (
    <button type="button" className="shelf-start" aria-label="What should we make? New design" aria-haspopup="dialog" onClick={event => open(event.currentTarget)}>
      <Icon><rect x="2" y="3" width="16" height="14" rx="3" /><circle cx="7" cy="8" r="1.5" /><path d="m3 15 5-4 3 2 3-3 4 4" /></Icon>
      What should we make?
      <span><Icon><path d="M10 17V3m-6 6 6-6 6 6" /></Icon></span>
    </button>
  )
}

// Older Macs only report exports. A newer Mac sends null when there is no PNG.
export function previewVersion({ previewMs, status }: MobileChat & { previewMs?: number | null }) {
  if (previewMs !== undefined) return previewMs
  return status.parts || status.printFiles ? status.lastMs : null
}

type Cache = Map<string, Blob>

function Preview({ path, cache }: { path: string; cache: Cache }) {
  const tile = useRef<HTMLSpanElement>(null)
  const [visible, setVisible] = useState(false)
  const [src, setSrc] = useState<string>()
  useEffect(() => {
    const observer = new IntersectionObserver(([entry]) => setVisible(entry.isIntersecting))
    observer.observe(tile.current!)
    return () => observer.disconnect()
  }, [])
  useEffect(() => {
    if (!visible) return
    const controller = new AbortController()
    const { signal } = controller
    let url: string | undefined
    const load = async () => {
      try {
        let image = cache.get(path)
        if (!image) {
          const response = await fetch(remoteUrl(path), { signal })
          if (!response.ok) return
          image = await response.blob()
          if (signal.aborted || image.type !== 'image/png') return
        }
        // Keep the last eight tiles (at most 32 MiB of PNGs) for a scroll back.
        cache.delete(path)
        cache.set(path, image)
        if (cache.size > 8) cache.delete(cache.keys().next().value!)
        url = URL.createObjectURL(image)
        setSrc(url)
      } catch {
        // The model icon stays in place if the Mac disconnects.
      }
    }
    void load()
    return () => {
      controller.abort()
      if (url) URL.revokeObjectURL(url)
      setSrc(undefined)
    }
  }, [visible, path, cache])
  return <span ref={tile}>{src ? <img src={src} alt="" onError={() => { cache.delete(path); setSrc(undefined) }} /> : <ModelIcon />}</span>
}

function Tile({ chat, now, online, previews, onOpen }: Omit<Props, 'chats' | 'start'> & { chat: MobileChat }) {
  const id = useId()
  const { status } = chat
  const version = previewVersion(chat)
  const line = standingLine(status, online)
  const category = designCategory(status)
  const title = category === 'model' || (category === 'working' && online) ? designLabels[category] : line.label
  const visible = category === 'ready' && status.printFiles > 1 ? line.text : title
  return (
    <button type="button" className="shelf-tile" aria-labelledby={id} aria-describedby={`${id}-state ${id}-time`} onClick={() => onOpen(chat.id)}>
      <span className="shelf-part" role="img" aria-label={chat.title}>
        {previews && version !== null ? <Preview key={version} cache={previews} path={`/api/v1/chats/${encodeURIComponent(chat.id)}/preview?v=${version}`} /> : <ModelIcon />}
      </span>
      <strong id={id}>{chat.title}</strong>
      {visible !== line.text && <span id={`${id}-state`} className="design-unseen">{line.text}</span>}
      <span id={visible === line.text ? `${id}-state` : undefined} className="shelf-state" data-tone={line.tone}>{visible}</span>
      <span id={`${id}-time`} className="shelf-detail">{when(status.lastMs, now)}</span>
    </button>
  )
}

type Props = {
  chats: MobileChat[]
  online: boolean
  previews?: Cache
  now: number
  onOpen: (id: string) => void
  start?: Start
}

export default function DesignShelf({ chats, start, ...props }: Props) {
  const room = useId()
  return (
    <ul className="shelf-grid" role="list">
      {chats.map(chat => <li key={chat.id}><Tile chat={chat} {...props} /></li>)}
      {start && (
        <li role="presentation">
          <button type="button" className="shelf-tile shelf-empty" aria-haspopup="dialog"
            aria-labelledby={room} aria-describedby={`${room}-detail`} onClick={event => start(event.currentTarget)}>
            <span className="shelf-part">
              <svg width="114" height="62" viewBox="0 0 114 62" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
                <path d="M1 18V1H18M96 1H113V18M113 44V61H96M18 61H1V44" />
              </svg>
            </span>
            <strong id={room}>Room for one more</strong>
            <span id={`${room}-detail`} className="shelf-detail">Start a new design</span>
          </button>
        </li>
      )}
    </ul>
  )
}
