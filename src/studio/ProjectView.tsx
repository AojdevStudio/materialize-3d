import { useState, type ReactNode } from 'react'
import { extensionOf } from '../../sidecar/src/fileKinds'
import type { Project, Turn, Waiting } from '../../sidecar/src/protocol'
import { fileUrl, studio, type ProjectFile } from './api'
import { BuildPlaceholder } from './BuildPlaceholder'
import { BuildBackgroundNote, BuildStatusColumn, useBuildStageController } from './BuildStageView'
import { ChatView } from './Chat'
import FileBody from './FileBody'
import { reporting } from './fileActions'
import { fileName, formatSize } from './files'
import ModelView from './ModelView'
import { duration, filamentWeight } from './PrintFiles'
import { NoSlicerProblem, SignedOutProblem, StoppedBuildProblem, WireframePart } from './ProblemView'
import ProjectFilesView, { FilePreviewPane } from './ProjectFilesView'
import { buildChecks, shortAnswer, type ProjectScreen as ScreenState, type ProjectTab } from './projectScreen'
import type { SetupCause } from './sendGate'
import { markPrinted } from './store'
import type { ChatItem } from './transcript'

type Props = {
  project: Project
  screen: ScreenState
  items: ChatItem[]
  running: boolean
  turn: Turn | null
  waiting: Waiting | null
  setupCause: SetupCause | undefined
  files: ProjectFile[]
  canRequestPrint: boolean
  notices: ReactNode
  composer: ReactNode
  onTab: (tab: ProjectTab) => void
  onSelectFile: (rel: string) => void
  onRequestPrint: () => void
  onStop?: () => void
  onFixSetup: () => void
  onError: (message: string) => void
}

function CheckMark() {
  return (
    <svg className="check-mark" width="17" height="17" viewBox="0 0 24 24" aria-hidden="true">
      <path d="M4 12l5 5L20 6" />
    </svg>
  )
}

function PrintReadyPanel({
  project,
  prints,
  printed,
  onError,
}: {
  project: string
  prints: ProjectFile[]
  printed: boolean
  onError: (message: string) => void
}) {
  const [chosenRel, setChosenRel] = useState<string | null>(null)
  const active = prints.find((p) => p.rel === chosenRel) ?? prints[0]
  const info = active.print
  const time = info?.printSeconds !== undefined ? duration(info.printSeconds) : undefined
  const grams = info?.filamentGrams !== undefined ? filamentWeight(info.filamentGrams) : undefined
  const material = info && info.filaments.length > 0 ? info.filaments.join(' + ') : undefined
  const layer = info?.layerHeightMm !== undefined ? `${info.layerHeightMm.toFixed(2)} mm` : undefined
  const rows = [
    info?.printer ? ['Printer', info.printer] : null,
    material ? ['Material', material] : null,
    layer ? ['Layer height', layer] : null,
  ].filter((row): row is [string, string] => row !== null)

  return (
    <div className="print-ready-copy" data-testid="print-files">
      {prints.length > 1 ? (
        <label className="print-file-picker">
          <span className="sr-only">Print file</span>
          <select aria-label="Print file" value={active.rel} onChange={(e) => setChosenRel(e.target.value)}>
            {prints.map((file) => (
              <option key={file.rel} value={file.rel}>
                {fileName(file.rel)}
              </option>
            ))}
          </select>
        </label>
      ) : (
        <p className="print-file-name" title={active.rel}>
          {fileName(active.rel)}
        </p>
      )}
      <h1>{prints.length === 1 ? 'Print file ready' : `${prints.length} print files ready`}</h1>
      <p className="stage-subtitle">Open it in Bambu Studio to review the settings, then start the print there.</p>

      {(time !== undefined || grams !== undefined) && (
        <div className="print-stats" data-testid="print-details">
          {time !== undefined && (
            <p className="print-stat">
              <strong>{time}</strong>
              <span>Print time</span>
            </p>
          )}
          {grams !== undefined && (
            <p className="print-stat">
              <strong>{grams}</strong>
              <span>Filament</span>
            </p>
          )}
        </div>
      )}

      {rows.length > 0 && (
        <dl className="print-specs">
          {rows.map(([label, value]) => (
            <div key={label} className="spec-row">
              <dt>{label}</dt>
              <dd>{value}</dd>
            </div>
          ))}
        </dl>
      )}

      <div className="print-actions">
        <button
          type="button"
          className="action primary"
          title={active.rel}
          data-testid="open-in-bambu"
          onClick={() => reporting(onError)(studio.openInBambu(project, active.rel))}
        >
          Open in Bambu Studio
        </button>
        {printed ? (
          <span className="printed-badge" data-testid="printed-badge">
            <CheckMark />
            Printed
          </span>
        ) : (
          <button type="button" className="link-action" onClick={() => markPrinted(project)}>
            Mark as printed
          </button>
        )}
      </div>
    </div>
  )
}

export default function ProjectScreen({
  project,
  screen,
  items,
  running,
  turn,
  waiting,
  setupCause,
  files,
  canRequestPrint,
  notices,
  composer,
  onTab,
  onSelectFile,
  onRequestPrint,
  onStop,
  onFixSetup,
  onError,
}: Props) {
  const signedOut = setupCause && (setupCause.kind === 'login' || setupCause.kind === 'turn-login') ? setupCause : null
  const noSlicer = setupCause?.kind === 'slicer'
  const stopped = waiting?.kind === 'error' ? waiting : null
  const pictureUrl = (rel: string) => fileUrl(project.id, rel)
  const stageModel =
    screen.kind === 'building'
      ? screen.model
      : screen.kind === 'result'
        ? screen.model
        : screen.kind === 'print-ready'
          ? (screen.model ?? screen.prints[0])
          : undefined
  const buildStage = useBuildStageController({
    projectId: project.id,
    running,
    stopped: stopped !== null,
    items,
    files,
    model: stageModel,
  })

  const layoutKind =
    screen.kind === 'first-response' || screen.kind === 'conversation'
      ? 'split-chat'
      : screen.kind === 'files'
        ? 'split-files'
        : screen.kind === 'guide'
          ? 'guide'
          : 'stage'

  const promptSlot = (
    <div className="project-prompt" data-layout={layoutKind}>
      {screen.kind === 'building' && <BuildBackgroundNote />}
      {screen.kind === 'result' && (
        <div className="prompt-meta">
          <strong>{fileName(screen.model.rel)}</strong>
          <span>{formatSize(screen.model.size)}</span>
        </div>
      )}
      <div className="prompt-box">{composer}</div>
      {screen.kind === 'result' && canRequestPrint && (
        <div className="prompt-cta">
          <button type="button" className="action primary" onClick={onRequestPrint}>
            Make print file
          </button>
        </div>
      )}
    </div>
  )

  switch (screen.kind) {
    case 'first-response':
      return (
        <div className="project-shell project-first-response" data-testid="project-screen" data-project-title={project.title}>
          <main className="chat project-chat-column" aria-label="Chat">
            {notices}
            {stopped && <StoppedBuildProblem project={project.id} waiting={stopped} onError={onError} />}
            <ChatView pictureUrl={pictureUrl} items={items} running={false} buildTurn={null} onError={onError} />
            {promptSlot}
          </main>
          <section className="project-stage project-empty-stage" aria-label="Model stage">
            {signedOut ? (
              <div className="stage-centered-problem">
                <SignedOutProblem cause={signedOut} onFix={onFixSetup} />
              </div>
            ) : noSlicer ? (
              <div className="stage-centered-problem">
                <NoSlicerProblem onFix={onFixSetup} />
              </div>
            ) : (
              <div className="empty-stage-copy">
                <WireframePart />
                <h2>Nothing built yet</h2>
                <p>Your model appears here once the agent builds it.</p>
              </div>
            )}
          </section>
        </div>
      )

    case 'building':
    case 'result':
    case 'print-ready': {
      const answer = screen.kind === 'result' ? shortAnswer(items) : undefined
      const checks = screen.kind === 'result' ? buildChecks(items) : []
      const showStageControls = screen.kind !== 'building' && buildStage.animation.mode !== 'frozen'
      const stageClass =
        screen.kind === 'print-ready'
          ? 'project-shell project-stage-screen project-print-ready'
          : screen.kind === 'building'
            ? 'project-shell project-stage-screen project-building-stage'
            : 'project-shell project-stage-screen'
      return (
        <main className={stageClass} aria-label={screen.kind === 'building' ? 'Build progress' : 'Chat'} data-testid="project-screen" data-project-title={project.title}>
          {notices && <div className="stage-notices">{notices}</div>}
          <div className="stage-grid">
            <section className="stage-left">
              {screen.kind === 'building' ? (
                <BuildStatusColumn
                  progress={buildStage.progress}
                  turn={turn}
                  onStop={onStop}
                  onShowWorkLog={() => onTab('conversation')}
                />
              ) : stopped ? (
                <StoppedBuildProblem
                  project={project.id}
                  waiting={stopped}
                  onSeeWorkLog={() => onTab('conversation')}
                  onError={onError}
                />
              ) : signedOut ? (
                <SignedOutProblem cause={signedOut} onFix={onFixSetup} />
              ) : screen.kind === 'print-ready' ? (
                <PrintReadyPanel
                  project={project.id}
                  prints={screen.prints}
                  printed={screen.printed}
                  onError={onError}
                />
              ) : (
                <>
                  <h1>{project.title}</h1>
                  {answer ? (
                    <p className="stage-subtitle">{answer}</p>
                  ) : (
                    <p className="stage-subtitle">
                      {screen.model.rel} · {formatSize(screen.model.size)}
                    </p>
                  )}
                  {checks.length > 0 && (
                    <ul className="stage-checks">
                      {checks.map((check) => (
                        <li key={check}>
                          <CheckMark />
                          <span>{check}</span>
                        </li>
                      ))}
                    </ul>
                  )}
                  {noSlicer && <NoSlicerProblem onFix={onFixSetup} />}
                </>
              )}
            </section>
            <section className="stage-model" aria-label="3D model">
              {stageModel ? (
                <ModelView
                  url={fileUrl(project.id, stageModel.rel, stageModel.modifiedMs)}
                  ext={extensionOf(stageModel.rel)}
                  studio
                  controls={showStageControls}
                  build={buildStage.animation}
                  retry
                />
              ) : (
                <BuildPlaceholder stage={buildStage.progress.stage.kind} />
              )}
            </section>
          </div>
          {promptSlot}
        </main>
      )
    }

    case 'conversation':
      return (
        <div className="project-shell project-conversation" data-testid="project-screen" data-project-title={project.title}>
          <main className="chat project-chat-column" aria-label="Chat">
            {notices}
            {stopped && <StoppedBuildProblem project={project.id} waiting={stopped} onError={onError} />}
            <ChatView
              pictureUrl={pictureUrl}
              items={items}
              running={running}
              buildTurn={running ? turn : null}
              onError={onError}
            />
            {promptSlot}
          </main>
          <section className="project-stage project-conversation-stage" aria-label="Model preview">
            <div className="conversation-model">
              {screen.model ? (
                <ModelView
                  url={fileUrl(project.id, screen.model.rel, screen.model.modifiedMs)}
                  ext={extensionOf(screen.model.rel)}
                  studio
                  controls={false}
                  retry
                />
              ) : (
                <div className="empty-stage-copy">
                  <WireframePart />
                  <h2>Nothing built yet</h2>
                  <p>Your model appears here once the agent builds it.</p>
                </div>
              )}
            </div>
            {(canRequestPrint || screen.prints.length > 0) && (
              <div className="conversation-stage-cta">
                {screen.prints.length > 0 ? (
                  <button
                    type="button"
                    className="action primary"
                    onClick={() => reporting(onError)(studio.openInBambu(project.id, screen.prints[0].rel))}
                  >
                    Open in Bambu Studio
                  </button>
                ) : (
                  <button type="button" className="action primary" onClick={onRequestPrint}>
                    Make print file
                  </button>
                )}
              </div>
            )}
          </section>
        </div>
      )

    case 'guide':
      return (
        <main className="project-shell project-guide-screen" aria-label="Chat" data-testid="project-screen" data-project-title={project.title}>
          {notices && <div className="stage-notices">{notices}</div>}
          <div className="guide-frame-wrap">
            {screen.file ? (
              <FileBody project={project.id} rel={screen.file.rel} version={screen.file.modifiedMs} />
            ) : (
              <div className="empty-stage-copy">
                <WireframePart />
                <h2>No guide yet</h2>
                <p>Assembly guides the agent writes appear here.</p>
              </div>
            )}
          </div>
          {promptSlot}
        </main>
      )

    case 'files':
      return (
        <div className="project-shell project-files-screen" data-testid="project-screen" data-project-title={project.title}>
          <ProjectFilesView
            project={project.id}
            title={project.title}
            files={files}
            selected={screen.selected}
            onSelect={onSelectFile}
            onError={onError}
          />
          <main className="project-files-preview" aria-label="Chat">
            {notices && <div className="stage-notices">{notices}</div>}
            <FilePreviewPane project={project.id} file={screen.selected} />
            {promptSlot}
          </main>
        </div>
      )
  }
}
