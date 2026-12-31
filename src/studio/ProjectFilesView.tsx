import { studio, type ProjectFile } from './api'
import FileBody from './FileBody'
import { RevealButton, reporting } from './fileActions'
import { fileName, formatSize, is3mf } from './files'
import { groupProjectFiles, previewableFile, type FileIconKind } from './projectScreen'

function FileIcon({ kind }: { kind: FileIconKind }) {
  switch (kind) {
    case 'model':
      return (
        <svg width="19" height="19" viewBox="0 0 24 24" aria-hidden="true">
          <path d="M12 2L2.5 7v10l9.5 5 9.5-5V7zM3 7l9 5 9-5m-9 5v10" />
        </svg>
      )
    case 'print':
      return (
        <svg width="19" height="19" viewBox="0 0 24 24" aria-hidden="true">
          <path d="M6 8V3h12v5M6 17H3V8h18v9h-3M6 14h12v7H6z" />
        </svg>
      )
    case 'image':
      return (
        <svg width="19" height="19" viewBox="0 0 24 24" aria-hidden="true">
          <path d="M3 5h18v14H3zM3 16l5-5 4 4 3-3 6 5" />
        </svg>
      )
    case 'guide':
      return (
        <svg width="19" height="19" viewBox="0 0 24 24" aria-hidden="true">
          <path d="M12 6c-3-2-6-2-9-1v14c3-1 6-1 9 1 3-2 6-2 9-1V5c-3-1-6-1-9 1zM12 6v14" />
        </svg>
      )
    case 'doc':
      return (
        <svg width="19" height="19" viewBox="0 0 24 24" aria-hidden="true">
          <path d="M6 2h8l5 5v15H6zM14 2v6h5M9 13h7M9 17h7" />
        </svg>
      )
  }
}

type Props = {
  project: string
  title: string
  files: ProjectFile[]
  selected?: ProjectFile
  onSelect: (rel: string) => void
  onError: (message: string) => void
}

export default function ProjectFilesView({ project, title, files, selected, onSelect, onError }: Props) {
  const groups = groupProjectFiles(files)
  const canPopOut = selected !== undefined && previewableFile(selected)

  return (
    <div className="files-list-pane">
      <div className="files-list-scroll">
        <header className="files-header">
          <h1>Project files</h1>
          <p>{title}</p>
        </header>
        <div className="files-groups" data-testid="files-list">
          {files.length === 0 && <p className="files-empty">No files yet.</p>}
          {groups.map((group) => (
            <section key={group.key} className="files-group" aria-label={group.title}>
              <h2>{group.title}</h2>
              <ul>
                {group.entries.map((entry) => {
                  const active = selected?.rel === entry.file.rel
                  return (
                    <li key={entry.file.rel}>
                      <button
                        type="button"
                        className={active ? 'file-item active' : 'file-item'}
                        aria-current={active ? 'true' : undefined}
                        title={entry.file.rel}
                        onClick={() => onSelect(entry.file.rel)}
                      >
                        <FileIcon kind={entry.icon} />
                        <span className="file-item-name">{entry.label}</span>
                        <span className="file-item-sub">{entry.subtitle}</span>
                      </button>
                    </li>
                  )
                })}
              </ul>
            </section>
          ))}
        </div>
        {selected && (
          <footer className="files-actions">
            <RevealButton project={project} rel={selected.rel} onError={onError} />
            {is3mf(selected.rel) && (
              <button
                type="button"
                className="link-action"
                onClick={() => reporting(onError)(studio.openInBambu(project, selected.rel))}
              >
                Open in Bambu Studio
              </button>
            )}
            {canPopOut && (
              <button
                type="button"
                className="link-action"
                data-testid="pop-out"
                onClick={() => reporting(onError)(studio.popOut(project, selected.rel, selected.modifiedMs))}
              >
                Open in its own window
              </button>
            )}
          </footer>
        )}
      </div>
    </div>
  )
}

export function FilePreviewPane({ project, file }: { project: string; file?: ProjectFile }) {
  if (!file) {
    return (
      <div className="file-preview-empty">
        <p>Select a file to preview it here.</p>
      </div>
    )
  }
  return (
    <div className="file-preview-wrap">
      <div className="file-preview-body">
        {previewableFile(file) ? (
          <FileBody project={project} rel={file.rel} version={file.modifiedMs} studio controls={false} />
        ) : (
          <p className="preview-note">No preview for this file.</p>
        )}
      </div>
      <div className="file-preview-caption">
        <strong>{fileName(file.rel)}</strong>
        <span>{formatSize(file.size)}</span>
      </div>
    </div>
  )
}
