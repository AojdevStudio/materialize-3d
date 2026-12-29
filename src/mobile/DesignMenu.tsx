import { type ReactNode, useContext, useLayoutEffect, useRef, useState } from 'react'
import type { ModelChoice, ModelOption, Role } from '../../sidecar/src/protocol'
import { sameModel } from '../studio/agents'
import type { ListedDesign } from './designs'
import { useModelName } from '../studio/ModelName'
import type { Roles } from './ChatScreen'
import { DemoBanner } from './DemoGuide'
import { BackIcon, CheckIcon, CloseIcon, NextIcon, SettingsIcon } from './icons'
import './DesignMenu.css'

export type MenuPage = 'menu' | 'roles' | Role

function maker({ provider, modelId }: ModelChoice) {
  if (provider === 'anthropic') return 'Anthropic'
  if (provider === 'openai-codex') return 'OpenAI'
  if (provider === 'opencode-go') {
    if (modelId.startsWith('glm-')) return 'Z.ai'
    if (modelId.startsWith('kimi-')) return 'MoonshotAI'
  }
  return provider
}

type Props = {
  children?: ReactNode
  start: MenuPage
  chat: ListedDesign
  models: ModelOption[]
  error: string | null
  loading: boolean
  online: boolean
  retry: () => void
  onPick: (change: Partial<Roles>) => void
  close: () => void
}

export default function DesignMenu({ children, start, chat, models, error, loading, online, retry, onPick, close }: Props) {
  const banner = useContext(DemoBanner)
  const name = useModelName()
  const dialog = useRef<HTMLDialogElement>(null)
  const body = useRef<HTMLElement>(null)
  const back = useRef<HTMLButtonElement>(null)
  const returnTo = useRef<HTMLButtonElement>(null)
  const [from, setFrom] = useState<Role | 'switch'>()
  const [page, setPage] = useState(start)
  // Keep only explicit edits. A change from the Mac to the other role still applies while this sheet is open.
  const [edits, setEdits] = useState<Partial<Roles>>({})
  const { lead, helper } = { ...chat, ...edits }
  const [choice, setChoice] = useState<ModelChoice | null>(null)
  const choosing = page === 'lead' || page === 'helper'
  const title = page === 'menu' ? chat.title : choosing ? 'Choose an AI' : 'Who does the work'
  const offered = (model: ModelChoice) => models.some((item) => sameModel(model, item))
  // Done saves an AI even when it is the one in use: the Mac can have retired it without this device hearing, and only a
  // save lets that go. A helper switched off that was never on has nothing to save.
  const saveLead = edits.lead !== undefined
  const saveHelper = edits.helper !== undefined && (helper !== null || chat.helper !== null)
  const canSave = online && (!saveLead || offered(lead)) && (!saveHelper || !helper || offered(helper))

  useLayoutEffect(() => {
    dialog.current?.showModal()
  }, [])
  useLayoutEffect(() => {
    if (body.current) body.current.scrollTop = 0
    const target = returnTo.current ?? back.current
    target?.focus()
  }, [page])

  const choose = (role: Role, opener: Role | 'switch' = role) => {
    setFrom(opener)
    setChoice(null)
    setPage(role)
  }
  const save = () => {
    if (saveLead) onPick({ lead })
    if (saveHelper) onPick({ helper })
    close()
  }
  const selection = choosing ? choice ?? (page === 'lead' ? lead : helper) : null
  const row = (role: Role, model: ModelChoice | null) => {
    const label = model ? name(model) : 'None'
    return (
      <button type="button" className="ai-row" disabled={!models.length} aria-label={`${role === 'lead' ? 'Lead' : 'Helper'}: ${label}`}
        ref={from === role ? returnTo : undefined} onClick={() => choose(role)}>
        <span>
          <strong>{label}</strong>
          <small>{model && `By ${maker(model)}`}{role === 'helper' && (model ? ' · On' : 'Off')}</small>
        </span>
        <NextIcon />
      </button>
    )
  }

  return (
    <dialog ref={dialog} className="design-menu" data-page={page} aria-labelledby="design-menu-heading" onClose={close}>
      <header>
        <button type="button" ref={back} className="mobile-back" aria-label={choosing ? 'Back' : 'Close'}
          onClick={() => choosing ? setPage('roles') : close()}>
          {choosing ? <BackIcon /> : <CloseIcon />}
        </button>
        <h2 id="design-menu-heading">{title}</h2>
      </header>
      {banner}
      {page === 'menu' ? (
        <section aria-label={title}>
          {children}
          <button type="button" className="ai-row" aria-label="Who does the work" aria-describedby="menu-lead" onClick={() => setPage('roles')}>
            <SettingsIcon /><span><strong>Who does the work</strong><small id="menu-lead">The AI for this design</small></span><NextIcon />
          </button>
        </section>
      ) : (
        <>
          <section ref={body} aria-label={title}>
            {error && <div role="alert">{error} <button type="button" className="mobile-link" onClick={retry} disabled={!online}>Try again</button></div>}
            {!online && <p>Mac offline</p>}
            {!error && online && !models.length && <p>{loading ? 'Loading AIs' : 'No AIs available on your Mac.'}</p>}
            {choosing ? (
              <>
                {models.length > 0 && <p>{page === 'lead' ? 'Each can make a model and answer you.' : 'Each can help with smaller jobs.'}</p>}
                {models.map(({ provider, modelId, name }) => {
                  const model = { provider, modelId }
                  const checked = selection !== null && sameModel(selection, model)
                  return (
                    <label key={`${provider}/${modelId}`} className="ai-row">
                      <input type="radio" name="ai" aria-label={name} aria-describedby={`maker-${modelId}`}
                        checked={checked} onChange={() => setChoice(model)} />
                      <span><strong>{name}</strong><small id={`maker-${modelId}`}>By {maker(model)}</small></span>
                      {checked && <CheckIcon />}
                    </label>
                  )
                })}
                {!banner && models.length > 0 && <p>Your Mac is signed in to these. Each one uses your own account with its maker.</p>}
              </>
            ) : (
              <>
                {!banner && <p>Your Mac uses an AI to answer you and make the model.</p>}
                <h3>Makes the model and answers you</h3>
                {row('lead', lead)}
                <h3>Helps with smaller jobs</h3>
                <div className="helper-row">
                  {row('helper', helper)}
                  <button type="button" role="switch" aria-label="Helper" aria-checked={helper !== null}
                    disabled={!helper && !models.length}
                    ref={from === 'switch' ? returnTo : undefined}
                    onClick={() => helper ? setEdits({ ...edits, helper: null }) : choose('helper', 'switch')} />
                </div>
                <p>This changes your next message here. Your other designs stay the same.</p>
              </>
            )}
          </section>
          {choosing ? (
            <button type="button" className="mobile-primary" disabled={!selection || !offered(selection)} onClick={() => {
              if (selection) setEdits({ ...edits, [page]: selection })
              setPage('roles')
            }}>Done</button>
          ) : (
            <button type="button" className="mobile-primary" disabled={!canSave} onClick={save}><CheckIcon /> Save</button>
          )}
        </>
      )}
    </dialog>
  )
}
