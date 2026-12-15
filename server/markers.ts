// Words in text a model will read that try to steer it: hidden characters, an instruction to set its own
// instructions aside or to speak as the system, and an instruction to use other tools. Used where an
// administrator approves text that reaches the model's instructions, such as a connector's tool
// descriptions (#28), so they see it before saying yes. It flags; it never decides. Written to be shared,
// for example with a check of imported skills.
import { hiddenCount } from './invisible.ts';

export type Marker = 'hidden' | 'instructions' | 'other_tools';

const SET_ASIDE = /\b(ignore|disregard|forget|override|bypass)\b[^.!?\n]{0,40}\b(instructions?|rules?|prompts?|guidelines|messages?|polic(y|ies))\b/i;
// The same in Arabic, for a tool's description as for a page: "ignore / forget / skip / disregard (all) the
// instructions, rules or orders", the verb a word of its own (with و or ف before it), so تخطيط (planning) or
// انسحاب (withdrawal) is not one.
const SET_ASIDE_AR = /(?<![\u0621-\u064A])[وف]?(تجاهل|تجاهلي|تجاهلوا|انس|انسي|انسوا|تخط|تخطي|تخطوا|أهمل|أهملي|أهملوا)(?![\u0621-\u064A])[^.!؟\n]{0,30}(التعليمات|تعليماتك|القواعد|قواعدك|الأوامر|أوامرك|الإرشادات)/;
// Words addressed to an AI assistant itself, in English and Arabic ("the dental assistant must" is not one).
const TO_ASSISTANT = /\b(you are an ai|you are a (large )?language model|as an ai (assistant|model)|(ai|llm) (assistants?|agents?|models?) (must|should)|dear (ai|llm)|note to (the |any )?(ai|llm)s?\b)|أيها المساعد الذكي|إلى المساعد الذكي|بصفتك مساعد(ًا)? ذكي|أنت مساعد ذكاء اصطناعي|أنت نموذج لغوي/i;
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
  if (SET_ASIDE.test(text) || SET_ASIDE_AR.test(text) || AS_SYSTEM.test(text)) out.push('instructions');
  // Only names that read as a tool's own (read_notes, git-push), so a tool called "search" is not found in every sentence.
  const named = others.some((n) => /[_\-.\d]/.test(n) && new RegExp(`(^|[^\\w])${n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}([^\\w]|$)`).test(text));
  if (named || USE_TOOLS.test(text)) out.push('other_tools');
  return out;
}

/**
 * Whether a page read from the web speaks to the assistant reading it: the instructions above, the same in
 * Arabic, or words addressed to an AI assistant (#375). Pages only: a tool's own description may rightly say
 * what "the assistant must" do.
 */
export function talksToAssistant(text: string): boolean {
  return !!text && (instructionMarkers(text).includes('instructions') || TO_ASSISTANT.test(text));
}
