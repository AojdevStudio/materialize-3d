import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { useState } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('@tauri-apps/api/core', () => ({ invoke: () => new Promise(() => {}) }))
vi.mock('@tauri-apps/api/event', () => ({ listen: () => Promise.resolve(() => {}) }))

import Settings, { type Section } from '../studio/Settings'
import TopBar from '../studio/TopBar'

function Open({ from }: { from: Section }) {
  const [section, setSection] = useState<Section>(from)
  return (
    <Settings
      section={section}
      onSection={setSection}
      onFix={() => {}}
      onClose={() => {}}
      onError={() => {}}
      error={null}
      signIn={null}
    />
  )
}

afterEach(cleanup)

describe('Settings navigation', () => {
  it.each([
    { from: 'agents', name: 'Printer and tools' },
    { from: 'printer', name: 'Phone and tablet' },
    { from: 'phone', name: 'Updates and privacy' },
    { from: 'updates', name: 'Agents and models' },
  ] as const)('$name opens its section and marks only itself current', ({ from, name }) => {
    render(<Open from={from} />)
    const nav = screen.getByRole('navigation', { name: 'Settings' })
    const item = within(nav).getByRole('button', { name })
    fireEvent.click(item)
    expect(screen.getByRole('region', { name })).toBeTruthy()
    const items = within(nav).getAllByRole('button')
    expect(items).toHaveLength(4)
    expect(items.map((each) => each.getAttribute('aria-current'))).toEqual(items.map((each) => (each === item ? 'page' : null)))
  })

  it('shares the top bar brand and shows Settings title and Done button', () => {
    render(
      <>
        <TopBar mode="plain" />
        <Open from="agents" />
      </>,
    )
    const [brand, settingsBrand] = screen.getAllByTestId('brand')
    expect(settingsBrand.outerHTML).toBe(brand.outerHTML)
    expect(screen.getByText('Settings')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Done' })).toBeTruthy()
  })

  it('puts an icon before each of the four sections', () => {
    render(<Open from="agents" />)
    const nav = screen.getByRole('navigation', { name: 'Settings' })
    const items = within(nav).getAllByRole('button')
    expect(items.map((item) => item.textContent?.trim())).toEqual([
      'Agents and models',
      'Printer and tools',
      'Phone and tablet',
      'Updates and privacy',
    ])
    for (const item of items) {
      const icon = item.firstElementChild as Element
      expect(icon.tagName.toLowerCase()).toBe('svg')
      expect(icon.getAttribute('aria-hidden')).toBe('true')
    }
  })
})
