import { DesignPicture } from './DemoGuide'
import { standingLine } from './designs'
import { libraryViews, type LibraryView } from './find'
import { ModelIcon, standingIcons } from './icons'
import type { PairedView } from './paired'

type Props = {
  view: PairedView
  refresh: () => void
  choice: LibraryView
  choose: (view: LibraryView) => void
  onOpen: (id: string) => void
  onDesigns: () => void
}

function EmptyLibrary({ view, refresh, choice, onDesigns }: Pick<Props, 'view' | 'refresh' | 'choice' | 'onDesigns'>) {
  const unknown = view.chats?.filter((chat) => choice.includes(chat) === undefined)
  if (unknown?.length) {
    if (view.link === 'offline') return <p role="status">Model files show when your computer is back.</p>
    if (view.link === 'connecting' || view.reading || unknown.some(({ id }) => view.checkingParts.has(id))) {
      return <p role="status">Loading the model files</p>
    }
    return (
      <p className="mobile-error" role="alert">
        The model files did not load.{' '}
        <button type="button" className="mobile-link" onClick={refresh}>Reload files</button>
      </p>
    )
  }
  return (
    <div className="design-state">
      <ModelIcon />
      <h2>{choice.empty}</h2>
      <p>{choice.hint}</p>
      <button type="button" className="mobile-secondary" onClick={onDesigns}>Open designs</button>
    </div>
  )
}

export default function LibraryScreen({ view, refresh, choice, choose, onOpen, onDesigns }: Props) {
  const models = view.chats?.filter(choice.includes) ?? []
  return (
    <>
      <div className="library-views" role="radiogroup" aria-label="Show models">
        {libraryViews.map((view) => (
          <label key={view.label}>
            <input type="radio" name="library" checked={choice === view} onChange={() => choose(view)} />
            {view.label}
          </label>
        ))}
      </div>
      {models.length ? (
        <ul className="library-grid">
          {models.map(({ id, title, status }) => {
            const line = standingLine(status, view.link === 'connected')
            return (
              <li key={id}>
                <button type="button" aria-label={title} aria-describedby={`model-${id}`} onClick={() => onOpen(id)}>
                  <span className="design-tile" role="img" aria-label={title}><DesignPicture id={id} /></span>
                  <strong>{title}</strong>
                  <span id={`model-${id}`} className="design-standing" data-tone={line.tone}>
                    {standingIcons[line.icon]} {line.label}
                  </span>
                </button>
              </li>
            )
          })}
        </ul>
      ) : (
        <EmptyLibrary view={view} refresh={refresh} choice={choice} onDesigns={onDesigns} />
      )}
    </>
  )
}
