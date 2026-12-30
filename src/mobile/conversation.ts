import type { Action, ChatItem, HandoffItem, NoteItem, StepState, ToolItem } from '../studio/transcript'

export const stepWords: Record<Action, Record<StepState, string>> = {
  read: {
    running: 'Looking at your files',
    done: 'Looked at your files',
    failed: 'Could not look at your files',
    stopped: 'Stopped looking at your files',
  },
  write: {
    running: 'Working on the model',
    done: 'Worked on the model',
    failed: 'Could not work on the model',
    stopped: 'Stopped working on the model',
  },
  run: {
    running: 'Building and checking',
    done: 'Built and checked',
    failed: 'Could not build and check',
    stopped: 'Stopped building and checking',
  },
  slice: {
    running: 'Making the print file',
    done: 'Made the print file',
    failed: 'Could not make the print file',
    stopped: 'Stopped making the print file',
  },
  helper: {
    running: 'Getting help with a smaller job',
    done: 'Got help with a smaller job',
    failed: 'Could not get help with a smaller job',
    stopped: 'Stopped getting help with a smaller job',
  },
  other: {
    running: 'Working on a step',
    done: 'Finished a step',
    failed: 'This step did not work',
    stopped: 'Stopped this step',
  },
}

/** `at` counts the turn's calls before this step. Calls are only added at the end, so it names the step for good. */
export type Step = { at: number; action: Action; state: StepState; calls: (ToolItem | HandoffItem)[]; notes: NoteItem[] }
export type Turn = { user?: Extract<ChatItem, { kind: 'user' }>; answers: string[]; steps: Step[] }

/** A message starts a turn. An imported chat can start with an answer instead, with no byline. */
export function conversation(items: ChatItem[]): Turn[] {
  const turns: Turn[] = []
  for (const item of items) {
    if (item.kind === 'byline') continue
    if (item.kind === 'user' || turns.length === 0) turns.push({ answers: [], steps: [] })
    const turn = turns[turns.length - 1]
    if (item.kind === 'user') turn.user = item
    else if (item.kind === 'text') turn.answers.push(item.text)
    else {
      for (const line of item.kind === 'trace' ? item.lines : [item]) {
        const last = turn.steps[turn.steps.length - 1]
        // buildChat starts every trace with a call. A note belongs to the step just above it.
        if (line.kind === 'note') {
          last.notes.push(line)
          continue
        }
        const action = line.kind === 'handoff' ? 'helper' : line.action
        if (last && last.notes.length === 0 && last.action === action && last.state === line.state) last.calls.push(line)
        else turn.steps.push({ at: turn.steps.reduce((calls, step) => calls + step.calls.length, 0), action, state: line.state, calls: [line], notes: [] })
      }
    }
  }
  return turns
}
