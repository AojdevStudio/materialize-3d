/**
 * Opens a sheet over the screen, with the focus on its title. Safari draws a ring around a button that a sheet
 * focuses, also after a tap. A title needs none, and VoiceOver reads it first.
 */
export function openSheet(sheet: HTMLDialogElement | null) {
  sheet?.showModal()
  const title = sheet?.querySelector('h2')
  if (!title) return
  title.tabIndex = -1
  title.focus()
}
