/**
 * The Blender engine's tools: each tool of the pinned rust-blender-mcp, offered to the model as the server describes
 * it and run in the project's own Blender. Two are left out. `session`, as the adapter owns which Blender a project
 * runs. `assets`, as it downloads HDRIs and textures a print does not need into a folder that goes with the Blender,
 * so a saved scene would lose them.
 */
import { defineTool, type ToolRegistration } from '@earendil-works/pi-durable'
import type { Schema } from '@earendil-works/pi-schema'
import { NoProjectFolder, ProjectEnv } from '../agent'
import type { ServerTool } from './pins'
import { canonical, placed, refusal } from './paths'
import type { BlenderSessions } from './session'

/** The server tools the adapter keeps from the model. */
const HIDDEN: readonly ServerTool[] = ['session', 'assets']

export function blenderTools(sessions: BlenderSessions): ToolRegistration[] {
  return sessions.tools
    .filter((tool) => !HIDDEN.includes(tool.name))
    .map((tool) =>
      defineTool({
        name: tool.name,
        description: tool.description,
        // The harness checks each call's args against the server's own schema before it runs.
        parameters: tool.inputSchema as Schema<Record<string, unknown>>,
        execute: async (given, api, context) => {
          const env = api.env
          if (!(env instanceof ProjectEnv)) throw new NoProjectFolder()
          const args = canonical(tool.name, given)
          const refused = refusal(tool.name, args, env.cwd)
          if (refused !== null) return { output: [{ type: 'text', text: `Refused ${JSON.stringify(refused.path)}: ${refused.reason}.` }], isError: true }
          const { args: sent, moved } = placed(tool.name, args, env.cwd)
          // A stop ends the call, as it ends a `run` command.
          const { content, isError } = await sessions.of(env.cwd).call(tool.name, sent, context.abortSignal)
          if (moved.length === 0) return { output: content, isError }
          const paths = `Paths sent to Blender:\n${moved.map(({ from, to }) => `${from} -> ${to}`).join('\n')}`
          return { output: [{ type: 'text', text: paths }, ...content], isError }
        },
      }),
    )
}
