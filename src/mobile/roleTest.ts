import { fireEvent, screen } from '@testing-library/react'

export function openRoles() {
  fireEvent.click(screen.getByLabelText('Design menu'))
  fireEvent.click(screen.getByText('Who does the work'))
}

export function shownPair() {
  openRoles()
  const lead = screen.getByLabelText(/^Lead: /).querySelector('strong')!.textContent
  const helper = screen.getByLabelText(/^Helper: /).querySelector('strong')!.textContent
  fireEvent.click(screen.getByLabelText('Close'))
  return { lead, helper }
}

export function pickRole(role: 'lead' | 'helper', name: string | null) {
  openRoles()
  if (name === null) {
    const toggle = screen.getByRole('switch')
    if (toggle.getAttribute('aria-checked') === 'true') fireEvent.click(toggle)
  } else {
    fireEvent.click(screen.getByLabelText(role === 'lead' ? /^Lead: / : /^Helper: /))
    const choice = screen.queryByRole('radio', { name })
    if (choice) {
      fireEvent.click(choice)
      fireEvent.click(screen.getByText('Done'))
    }
  }
  const save = screen.queryByText('Save')
  if (save && !save.hasAttribute('disabled')) fireEvent.click(save)
  else fireEvent.click(screen.getByLabelText('Close'))
}
