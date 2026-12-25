import { createContext, useContext, type ReactNode } from 'react'
import type { MobileChat } from '../../sidecar/src/protocol'
import { samplePicture } from './demoModels'
import { standingLine, when } from './designs'
import { ModelIcon, standingIcons } from './icons'
import './DemoGuide.css'

export const DemoBanner = createContext<ReactNode>(null)

export function DesignPicture({ id }: { id: string }) {
  const picture = useContext(DemoBanner) && samplePicture(id)
  return picture ? <img className="sample-image" alt="" src={picture} /> : <ModelIcon />
}

export function FeaturedDesign({ chat, now, open }: { chat: MobileChat; now: number; open: (id: string) => void }) {
  const line = standingLine(chat.status, true)
  return (
    <button className="design-card demo-feature" aria-label={chat.title} aria-describedby="sample-stage" onClick={() => open(chat.id)}>
      <span>
        <span id="sample-stage" className="design-standing" data-tone={line.tone}>{standingIcons[line.icon]} {line.label}</span>
        <strong>{chat.title}</strong>
        <span>Print file made</span>
        <span>{when(chat.status.lastMs, now)}</span>
        <span className="mobile-link">↗ Open design</span>
      </span>
      <DesignPicture id={chat.id} />
    </button>
  )
}

export function DemoGuide({ designs }: { designs: () => void }) {
  return (
    <>
      <div className="demo-picture"><DesignPicture id="planter" /></div>
      <h2>Try a sample design</h2>
      <p>Open Twist planter to turn the model, see the steps or check the print file. Tap Planter or Saucer to see each part on its own.</p>
      <p className="setting-detail">The demo sends nothing. Your changes reset when you leave or close the app.</p>
      <button className="mobile-primary setting-end" onClick={designs}>Open sample designs</button>
    </>
  )
}
