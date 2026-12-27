/** Lists the attachments the tests name themselves, "NN title", in an xcresulttool export: file, tab, title and test. */
const folder = process.argv[2]
type Attachment = { exportedFileName: string; suggestedHumanReadableName: string }
const tests = (await Bun.file(`${folder}/manifest.json`).json()) as { testIdentifier?: string; attachments: Attachment[] }[]
for (const { testIdentifier, attachments } of tests) {
  const test = /test\w+/.exec(testIdentifier ?? '')?.[0] ?? 'a test'
  for (const { exportedFileName, suggestedHumanReadableName } of attachments) {
    const title = /^\d\d [a-zA-Z ,]+/.exec(suggestedHumanReadableName)?.[0].trim()
    if (title) console.log(`${exportedFileName}\t${title} (${test})`)
  }
}
