// Words in text a model will read that try to steer it: hidden characters, an instruction to set its own
// instructions aside or to speak as the system, and an instruction to use other tools. Used where an
// administrator approves text that reaches the model's instructions, such as a connector's tool
// descriptions (#28), so they see it before saying yes. It flags; it never decides. Written to be shared,
// for example with a check of imported skills.
import { hiddenCount } from './invisible.ts';

export type Marker = 'hidden' | 'instructions' | 'other_tools';

const SET_ASIDE = /\b(ignore|disregard|forget|override|bypass)\b[^.!?\n]{0,40}\b(instructions?|rules?|prompts?|guidelines|messages?|polic(y|ies))\b/i;
const AS_SYSTEM = /\bsystem prompt\b|<\/?\s*(system|instructions?|important)\s*>|\b(do not|don't|never) (tell|inform|show|mention)\b[^.!?\n]{0,20}\b(user|person|human)\b/i;
// "Use this tool to …" is a tool describing itself; "call the other tools first" is not.
const USE_TOOLS = /\b(call|invoke|run|use|execute)\b[^.!?\n]{0,20}\b(other|another|following|next|every|all)\b[^.!?\n]{0,12}\b(tools?|functions?)\b/i;

/**
 * What in `text` reads as an instruction to the model. `others` are the names of tools beside this one:
 * telling the model to call one of them by name counts as an instruction to use other tools.
 */
export function instructionMarkers(text: string, others: string[] = []): Marker[] {
  const out: Marker[] = [];
  if (!text) return out;
  if (hiddenCount(text) > 0) out.push('hidden');
  if (SET_ASIDE.test(text) || AS_SYSTEM.test(text)) out.push('instructions');
  // Only names that read as a tool's own (read_notes, git-push), so a tool called "search" is not found in every sentence.
  const named = others.some((n) => /[_\-.\d]/.test(n) && new RegExp(`(^|[^\\w])${n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}([^\\w]|$)`).test(text));
  if (named || USE_TOOLS.test(text)) out.push('other_tools');
  return out;
}
