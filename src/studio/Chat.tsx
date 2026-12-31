import type { Turn } from '../../sidecar/src/protocol'
import { BuildDetails } from './BuildDetails'
import { useModelName } from './ModelName'
import { fileName } from './files'
import { useChatScroll } from './useChatScroll'
import Markdown from './Markdown'
import { Mark } from './marks'
import Trace, { Handoff, Working } from './Trace'
import type { ChatItem } from './transcript'

interface ChatViewProps {
  /** Where a message's picture loads from. Without it a picture shows by its name, as the phone does. */
  pictureUrl?: (rel: string) => string
  items: ChatItem[]
  running: boolean
  /** When the running turn started, for how long it has worked. */
  startedMs?: number
  /** Whether the chat is out of sight, as on a phone's Model tab. Off by default. */
  hidden?: boolean
  /** Whether the reader keeps their place when the view changes size, as when a phone folds. Off by default. */
  keepPlace?: boolean
  buildTurn?: Turn | null
  /** Optional map from ChatItem index (for `kind === 'text'`) to version number, shown when multiple answers made versions. */
  versionsByItem?: Map<number, number>
  selectedVersion?: number | null
  onPickVersion?: (version: number) => void
  onError: (message: string) => void
}

export function ChatView({
  pictureUrl,
  items,
  running,
  buildTurn,
  startedMs = buildTurn?.startedMs,
  hidden = false,
  keepPlace = false,
  versionsByItem,
  selectedVersion,
  onPickVersion,
  onError,
}: ChatViewProps) {
  const modelName = useModelName()
  const build = running ? buildTurn : null
  const { list, end } = useChatScroll(items, running, {
    hidden,
    keepPlace: keepPlace || !!build,
    scrollWithinList: running && buildTurn !== undefined,
  })
  // A running trace or handoff says the turn works, so the separate line would say it twice.
  const shownWorking = items.some((item) => (item.kind === 'trace' && item.running) || (item.kind === 'handoff' && item.state === 'running'))
  const messages = (
    <div ref={list} className="messages" data-testid="messages">
      {items.map((item, i) => {
        switch (item.kind) {
          case 'user': {
            const named = pictureUrl === undefined ? [...item.images, ...item.files] : item.files
            return (
              <div key={i} className="msg-user">
                {pictureUrl !== undefined && item.images.length > 0 && (
                  <div className="msg-images">
                    {item.images.map((rel) => <img key={rel} src={pictureUrl(rel)} alt={rel} />)}
                  </div>
                )}
                {named.length > 0 && (
                  <ul className="msg-files">
                    {named.map((rel) => <li key={rel}>{fileName(rel)}</li>)}
                  </ul>
                )}
                {item.text && <div className="bubble">{item.text}</div>}
              </div>
            )
          }
          case 'byline':
            return (
              <div key={i} className="msg-byline" data-testid="byline">
                <Mark modelId={item.model.modelId} />
                {modelName(item.model)}
              </div>
            )
          case 'text': {
            const madeVersion = versionsByItem?.get(i)
            const showChip = madeVersion !== undefined && (versionsByItem?.size ?? 0) >= 2 && onPickVersion !== undefined
            return (
              <div key={i}>
                <div className="msg-agent"><Markdown text={item.text} onError={onError} /></div>
                {showChip && (
                  <button
                    type="button"
                    className="msg-version-tag"
                    aria-pressed={selectedVersion === madeVersion}
                    onClick={() => onPickVersion(madeVersion)}
                  >
                    Made Version {madeVersion}
                  </button>
                )}
              </div>
            )
          }
          case 'trace':
            return <Trace key={item.id} trace={item} startedMs={startedMs} onError={onError} />
          case 'handoff':
            // A provider can reuse a call id in a later turn, so the place in the chat keeps two such entries apart.
            return <Handoff key={`${i}:${item.id}`} handoff={item} />
        }
      })}
      {running && !shownWorking && !build && <Working startedMs={startedMs} />}
      <div ref={end} />
    </div>
  )
  return (
    <>
      {messages}
      {build && (
        <footer className="build-details" data-testid={shownWorking ? undefined : 'working'}>
          <BuildDetails key={build.work ?? build.requestId} turn={build} />
        </footer>
      )}
    </>
  )
}
