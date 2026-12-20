// rodar_script: the agent writes a short JavaScript that reads from its connectors, filters and adds up,
// and only the end result goes back to the model (programmatic tool calling, done by the app's gateway).
// What the core (src/core/script/*, runs.ts) and the screen (step-view.ts, Conversation.tsx) agree on:
// the tool's name, the fixed label of its row, and its limits.
import { L } from './lang'

export const SCRIPT_TOOL = 'rodar_script'

// The script's own row. Its label is fixed (closeThinking rewrites the label of whatever is still running
// when a reply ends); what the agent said the script does goes in Step.what, and the code in Step.input.
// Its calls are rows of their own, each with Step.parent set to this row's id.
// Plain words for the person: they see "several lookups at once", never "script".
export const scriptLabel = (): string => L('shared.script.ranSeveralLookups')

export const SCRIPT_MAX_CALLS = 50 // tool calls in one script
export const SCRIPT_WALL_MS = 120_000 // the whole script, waiting for its calls included
export const SCRIPT_MAX_RESULT_BYTES = 4_000_000 // one inner call's result, handed whole to the script; past it, an error
