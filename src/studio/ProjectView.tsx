import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { extensionOf } from '../../sidecar/src/fileKinds'
import type { ChatEntry, Project, Turn, VersionsView, Waiting } from '../../sidecar/src/protocol'
import { fileUrl, studio, versionFileUrl, type ProjectFile } from './api'
import { BuildPlaceholder } from './BuildPlaceholder'
import { BuildBackgroundNote, BuildStatusColumn, useBuildStageController } from './BuildStageView'
import { ChatView } from './Chat'
import CompareView from './CompareView'
import FileBody from './FileBody'
import { reporting } from './fileActions'
import { fileName, formatSize, madeBefore } from './files'
import ModelView from './ModelView'
import { duration, filamentWeight } from './PrintFiles'
import { NoSlicerProblem, SignedOutProblem, StoppedBuildProblem, WireframePart } from './ProblemView'
import ProjectFilesView, { FilePreviewPane } from './ProjectFilesView'
import { buildChecks, shortAnswer, type ProjectScreen as ScreenState, type ProjectTab } from './projectScreen'
import type { SetupCause } from './sendGate'
import { AllSizesPanel, SingleSizePanel, SizeEntryAction, SizePromptActions, SizePromptMeta, type JigControl } from './SizePanels'
import { changedEntries, describeStale } from './sizeSession'
import { markPrinted } from './store'
import type { ChatItem } from './transcript'
import { latestAnswerVersion, versionSubtitle } from './versionDiff'

type Props = {
  project: Project
  screen: ScreenState
  items: ChatItem[]
  entries?: ChatEntry[]
  running: boolean
  turn: Turn | null
  waiting: Waiting | null
  setupCause: SetupCause | undefined
  files: ProjectFile[]
  canRequestPrint: boolean
  jig?: JigControl
  versions?: VersionsView | null
  compare?: {
    open: boolean
    restoring: boolean
    error: string | null
    engineDown: boolean
    onClose: () => void
    onRestore: (version: number) => void
  }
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
  model,
  prints,
  printed,
  updating,
  onNewPrint,
  onError,
}: {
  project: string
  model: ProjectFile | undefined
  prints: ProjectFile[]
  printed: boolean
  /** The part on screen is not the newest yet, so its print file is not opened beside it. */
  updating: boolean
  /** Asks the agent for a new print file, when it can be asked now. */
  onNewPrint: (() => void) | undefined
  onError: (message: string) => void
}) {
  const [chosenRel, setChosenRel] = useState<string | null>(null)
  const active = prints.find((p) => p.rel === chosenRel) ?? prints[0]
  const outdated = madeBefore(active, model)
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
      <h1>{outdated ? 'Print file out of date' : prints.length === 1 ? 'Print file ready' : `${prints.length} print files ready`}</h1>
      <p className="stage-subtitle">
        {outdated
          ? 'The part changed after this file was made, so it would print the old one.'
          : 'Open it in Bambu Studio to review the settings, then start the print there.'}
      </p>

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
        {outdated && onNewPrint && (
          <button type="button" className="action primary" onClick={onNewPrint}>
            Make new print file
          </button>
        )}
        <button
          type="button"
          className={outdated ? 'action' : 'action primary'}
          title={active.rel}
          data-testid="open-in-bambu"
          disabled={updating}
          onClick={() => reporting(onError)(studio.openInBambu(project, active.rel))}
        >
          {outdated ? 'Open the old file' : 'Open in Bambu Studio'}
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
  entries = [],
  running,
  turn,
  waiting,
  setupCause,
  files,
  canRequestPrint,
  jig,
  versions,
  compare,
  notices,
  composer,
  onTab,
  onSelectFile,
  onRequestPrint,
  onStop,
  onFixSetup,
  onError,
}: Props) {
  const [updating, setUpdating] = useState(false)
  const [pickedConversationVersion, setPickedConversationVersion] = useState<number | null>(null)
  useEffect(() => {
    setPickedConversationVersion(null)
  }, [project.id, versions?.current])
  const versionsByItem = useMemo(() => {
    const map = new Map<number, number>()
    const byEntry = new Map<number, number>()
    for (const v of versions?.versions ?? []) {
      if (v.assistantEntryId !== undefined) byEntry.set(v.assistantEntryId, v.number)
    }
    if (byEntry.size === 0) return map
    // Match each assistant text ChatItem in order to its committed assistant ChatEntry.
    const assistantTexts = entries.filter(
      (e): e is Extract<ChatEntry, { kind: 'assistant' }> => e.kind === 'assistant' && e.text.trim() !== '',
    )
    let cursor = 0
    for (let i = 0; i < items.length; i++) {
      const item = items[i]
      if (item.kind !== 'text') continue
      while (cursor < assistantTexts.length && assistantTexts[cursor]!.text !== item.text) cursor++
      const matched = assistantTexts[cursor]
      if (matched) {
        const verNum = byEntry.get(matched.id)
        if (verNum !== undefined) map.set(i, verNum)
        cursor++
      }
    }
    return map
  }, [versions?.versions, entries, items])

  const signedOut = setupCause && (setupCause.kind === 'login' || setupCause.kind === 'turn-login') ? setupCause : null
  const noSlicer = setupCause?.kind === 'slicer'
  const stopped = waiting?.kind === 'error' ? waiting : null
  const turnWaiting = waiting !== null
  const pictureUrl = (rel: string) => fileUrl(project.id, rel)
  const sizePanelMode =
    jig && !turnWaiting && (screen.kind === 'result' || screen.kind === 'print-ready')
      ? jig.state.panel.kind
      : 'closed'
  const sizeOverlay =
    jig && jig.state.availability.status === 'ready' && !turnWaiting
      ? (() => {
          const { sizes, baseline, draft, highlightedId, panel, rebuilding } = jig.state.availability.status === 'ready'
            ? { sizes: jig.state.availability.sizes, ...jig.state }
            : { sizes: [], ...jig.state }
          const highlightedPointed = highlightedId && sizes.some((s) => s.id === highlightedId && s.points) ? highlightedId : null
          const changedPointed =
            panel.kind === 'all'
              ? (changedEntries(sizes, baseline, draft).find((c) => sizes.some((s) => s.id === c.id && s.points))?.id ?? null)
              : null
          return {
            sizes,
            draft,
            activeId: panel.kind === 'single' ? panel.id : (highlightedPointed ?? changedPointed),
            panelMode: sizePanelMode,
            rebuilding,
            onPickSize: (id: string) => jig.actions.openSingle(id),
          }
        })()
      : undefined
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

  // Stop and Show work log go away with the build screen. Someone on the keyboard then starts at the view that comes.
  const leaving = useRef(false)
  const building = screen.kind === 'building'
  useEffect(() => {
    if (building || !leaving.current) return
    leaving.current = false
    if (document.activeElement !== document.body) return
    const main = document.querySelector<HTMLElement>('main.chat, main.project-shell, .project-shell main')
    if (!main) return
    main.tabIndex = -1
    main.focus({ preventScroll: true })
  }, [building])

  const layoutKind =
    screen.kind === 'first-response' || screen.kind === 'conversation'
      ? 'split-chat'
      : screen.kind === 'files'
        ? 'split-files'
        : screen.kind === 'guide'
          ? 'guide'
          : 'stage'

  const versionList = versions?.versions ?? []
  const currentVersionIdx =
    versions?.current != null ? versionList.findIndex((v) => v.number === versions.current) : versionList.length - 1
  const currentVersion = currentVersionIdx >= 0 ? versionList[currentVersionIdx] : undefined
  const previousVersion = currentVersionIdx > 0 ? versionList[currentVersionIdx - 1] : undefined

  const promptSlot = (
    <div className="project-prompt" data-layout={layoutKind}>
      {screen.kind === 'building' && <BuildBackgroundNote />}
      {jig && sizePanelMode !== 'closed' && stageModel ? (
        <SizePromptMeta jig={jig} modelRel={stageModel.rel} modelSize={stageModel.size} />
      ) : (
        (screen.kind === 'result' || (screen.kind === 'print-ready' && currentVersion !== undefined)) && (
          <div className="prompt-meta" data-testid="version-line">
            {currentVersion ? (
              <>
                <strong>
                  Version {currentVersion.number}
                  {versions?.unsaved ? ' · edited' : ''}
                </strong>
                <span>{versionSubtitle(currentVersion, previousVersion)}</span>
              </>
            ) : (
              screen.kind === 'result' && (
                <>
                  <strong>{fileName(screen.model.rel)}</strong>
                  <span>{formatSize(screen.model.size)}</span>
                </>
              )
            )}
          </div>
        )
      )}
      <div className="prompt-box">{composer}</div>
      {jig && sizePanelMode !== 'closed' ? (
        <SizePromptActions jig={jig} />
      ) : (
        screen.kind === 'result' &&
        canRequestPrint && (
          <div className="prompt-cta">
            <button type="button" className="action primary" onClick={onRequestPrint}>
              Make print file
            </button>
          </div>
        )
      )}
    </div>
  )

  if (compare?.open && versions && versions.versions.length >= 2) {
    return (
      <CompareView
        project={project}
        versions={versions}
        liveSizes={jig?.state.availability.status === 'ready' ? jig.state.availability.sizes : []}
        files={files}
        running={running}
        engineDown={compare.engineDown}
        restoring={compare.restoring}
        error={compare.error}
        canRequestPrint={canRequestPrint}
        canRequestNewPrint={jig?.canRequestNewPrint ?? false}
        composer={composer}
        onClose={compare.onClose}
        onRestore={compare.onRestore}
        onRequestPrint={() => {
          compare.onClose()
          onRequestPrint()
        }}
        onRequestNewPrint={
          jig?.onRequestNewPrint
            ? () => {
                compare.onClose()
                jig.onRequestNewPrint()
              }
            : undefined
        }
        onOpenPrint={(rel) => reporting(onError)(studio.openInBambu(project.id, rel))}
      />
    )
  }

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
      // After a size change here, the chat's last answer and its checks describe the part as it was.
      const resized = jig?.state.resized === true
      const answer = resized ? 'You changed its sizes on this Mac since the last message.' : shortAnswer(items)
      const checks = jig?.state.checks ?? (resized ? [] : buildChecks(items))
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
          <div className="stage-grid" data-size-panel={sizePanelMode}>
            <section className="stage-left">
              {screen.kind === 'building' ? (
                <BuildStatusColumn
                  progress={buildStage.progress}
                  turn={turn}
                  onStop={onStop && (() => {
                    leaving.current = true
                    onStop()
                  })}
                  onShowWorkLog={() => {
                    leaving.current = true
                    onTab('conversation')
                  }}
                />
              ) : stopped ? (
                <StoppedBuildProblem
                  project={project.id}
                  waiting={stopped}
                  onSeeWorkLog={() => onTab('conversation')}
                  onError={onError}
                />
              ) : jig && sizePanelMode === 'single' ? (
                <SingleSizePanel jig={jig} />
              ) : jig && sizePanelMode === 'all' ? (
                <AllSizesPanel jig={jig} />
              ) : signedOut && screen.kind !== 'print-ready' ? (
                <>
                  <SignedOutProblem cause={signedOut} onFix={onFixSetup} />
                  {jig && !turnWaiting && <SizeEntryAction jig={jig} showUnavailable={false} />}
                </>
              ) : screen.kind === 'print-ready' ? (
                <>
                  <PrintReadyPanel
                    project={project.id}
                    model={screen.model}
                    prints={screen.prints}
                    printed={screen.printed}
                    updating={updating}
                    onNewPrint={jig?.canRequestNewPrint ? jig.onRequestNewPrint : undefined}
                    onError={onError}
                  />
                  {jig && !turnWaiting && <SizeEntryAction jig={jig} showUnavailable={false} />}
                  {signedOut && <SignedOutProblem cause={signedOut} onFix={onFixSetup} inline />}
                  {noSlicer && <NoSlicerProblem onFix={onFixSetup} />}
                </>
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
                  {jig && <SizeEntryAction jig={jig} />}
                  {jig && jig.state.stale.length > 0 && (
                    <div className="size-feedback size-feedback-stale" role="status" data-testid="size-stale">
                      <p>{describeStale(jig.state.stale)}</p>
                      {jig.state.stale.includes('print') && jig.canRequestNewPrint && (
                        <button type="button" className="link-action" onClick={jig.onRequestNewPrint}>
                          Make new print file
                        </button>
                      )}
                    </div>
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
                  onUpdating={setUpdating}
                  build={buildStage.animation}
                  retry
                  sizeOverlay={screen.kind === 'building' ? undefined : sizeOverlay}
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

    case 'conversation': {
      const printOutdated = screen.prints.length > 0 && madeBefore(screen.prints[0], screen.model)
      // The part here is the live one, which the print button is for, until the person picks a version an answer made.
      const picked = pickedConversationVersion !== null ? versionList.find((v) => v.number === pickedConversationVersion) : undefined
      const shownVer = picked ?? currentVersion
      const saved = picked && (picked.number !== versions?.current || versions.unsaved) ? picked : undefined
      const edited = !saved && versions?.unsaved === true
      const convModelUrl = saved
        ? versionFileUrl(project.id, saved.number, saved.modelRel)
        : screen.model
          ? fileUrl(project.id, screen.model.rel, screen.model.modifiedMs)
          : undefined
      const convModelExt = saved
        ? extensionOf(saved.modelRel)
        : screen.model
          ? extensionOf(screen.model.rel)
          : ''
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
              versionsByItem={versionsByItem}
              selectedVersion={shownVer?.number ?? null}
              onPickVersion={(num) => setPickedConversationVersion(num)}
              onError={onError}
            />
            {promptSlot}
          </main>
          <section className="project-stage project-conversation-stage" aria-label="Model preview">
            <div className="conversation-model">
              {convModelUrl ? (
                <ModelView
                  url={convModelUrl}
                  ext={convModelExt}
                  onUpdating={setUpdating}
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
            {shownVer && convModelUrl && (
              <p className="conversation-version-caption" data-testid="conversation-version">
                <strong>
                  Version {shownVer.number}
                  {edited ? ' · edited' : ''}
                </strong>
                {edited
                  ? 'Changed since it was saved'
                  : shownVer.source === 'sizes'
                    ? 'Saved from size changes'
                    : picked || latestAnswerVersion(versionList, entries)?.number === shownVer.number
                      ? 'Made by this answer'
                      : 'The current version'}
              </p>
            )}
            {saved ? (
              <div className="conversation-stage-cta">
                <button type="button" className="action" onClick={() => setPickedConversationVersion(null)}>
                  Show the current part
                </button>
              </div>
            ) : (canRequestPrint || (screen.prints.length > 0 && (!printOutdated || jig?.canRequestNewPrint))) && (
              <div className="conversation-stage-cta">
                {printOutdated ? (
                  <button type="button" className="action primary" onClick={jig?.onRequestNewPrint}>
                    Make new print file
                  </button>
                ) : screen.prints.length > 0 ? (
                  <button
                    type="button"
                    className="action primary"
                    disabled={updating}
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
    }

    case 'guide':
      return (
        <main className="project-shell project-guide-screen" aria-label="Chat" data-testid="project-screen" data-project-title={project.title}>
          {notices && <div className="stage-notices">{notices}</div>}
          {stopped && (
            <div className="stage-stopped">
              <StoppedBuildProblem project={project.id} waiting={stopped} onError={onError} />
            </div>
          )}
          {screen.file && madeBefore(screen.file, screen.model) && (
            <p className="guide-outdated" role="status">The part changed after this guide was written, so its sizes can be old.</p>
          )}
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
            {stopped && (
              <div className="stage-stopped">
                <StoppedBuildProblem project={project.id} waiting={stopped} onError={onError} />
              </div>
            )}
            <FilePreviewPane project={project.id} file={screen.selected} />
            {promptSlot}
          </main>
        </div>
      )
  }
}
