import type { MobileChat } from '../../sidecar/src/protocol'
import { DesignPicture } from './DemoGuide'
import { standingLine } from './designs'
import { libraryViews, type LibraryView } from './find'
import { ModelIcon, standingIcons } from './icons'

type Props = {
  chats: MobileChat[]
  online: boolean
  choice: LibraryView
  choose: (view: LibraryView) => void
  onOpen: (id: string) => void
  onDesigns: () => void
}

export default function LibraryScreen({ chats, online, choice, choose, onOpen, onDesigns }: Props) {
  const models = chats.filter(choice.includes)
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
            const line = standingLine(status, online)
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
        <div className="design-state">
          <ModelIcon />
          <h2>{choice.empty}</h2>
          <p>{choice.hint}</p>
          <button type="button" className="mobile-secondary" onClick={onDesigns}>Open designs</button>
        </div>
      )}
    </>
  )
}
