// Contract between the agent harness and model providers. Adapters translate this neutral
// shape to each vendor's wire format. Nothing outside server/providers knows vendor details.
import type { DataClass } from '../config.ts';
import type { Effort } from './effort.ts';
import type { WebSearchOpts, WebSearchOut } from './websearch.ts';

export type ProviderKind =
  | 'demo' // built-in offline model, always available
  | 'openai' // api.openai.com
  | 'azure-openai' // Azure OpenAI / Azure AI Foundry deployments
  | 'anthropic' // api.anthropic.com
  | 'gemini' // Google AI Studio (generativelanguage.googleapis.com)
  | 'vertex' // Google Vertex AI (OAuth token or API key)
  | 'xai' // Grok, api.x.ai
  | 'chatgpt-plan' // a person's own ChatGPT plan, through Sign in with ChatGPT (desktop app)
  | 'cli-plan' // a person's own Claude, ChatGPT, Grok or Google plan, through the provider's own tool signed in on this computer
  | 'bedrock' // AWS Bedrock via its OpenAI-compatible endpoint
  | 'openai-compatible' // vLLM, Ollama, LM Studio, OpenRouter, Core42, Groq, DeepSeek, Mistral, ...
  | 'anthropic-compatible' // gateways that speak the Anthropic Messages API
  | 'custom-http'; // any other JSON model API, described by a request template and an answer path

/** Where the model runs. The router never sends a data class to a model whose residency does not allow it. */
export type Residency = 'on-box' | 'client-network' | 'in-country-cloud' | 'global-cloud';

export interface Connection {
  id: string;
  kind: ProviderKind;
  name: string;
  /** The same name in Arabic, when Sullam wrote it (the built-in connection). A name a person typed stays as written. */
  name_ar?: string | null;
  baseUrl?: string | null;
  apiKey?: string | null; // decrypted in memory only
  headers?: Record<string, string> | null;
  residency: Residency;
  maxClass: DataClass; // highest data class this connection may receive
  enabled: boolean;
  extra?: Record<string, any> | null; // api ('responses'|'chat'|'anthropic'), apiVersion, deployment, project, location, region, model ...
  owner?: string | null; // set for a person's own connection ("My AI accounts"); null for organisation connections
}

export interface ModelInfo {
  id: string;
  label?: string;
  contextWindow?: number;
  capabilities?: Array<'chat' | 'tools' | 'vision' | 'embed' | 'audio' | 'reasoning'>;
}

export type ContentPart =
  | { type: 'text'; text: string }
  | { type: 'image'; mime: string; data: string /* base64 */ };

export interface ToolCall {
  id: string;
  name: string;
  arguments: Record<string, any>;
  /** Vendor data that must travel back with the call unchanged (e.g. Gemini thoughtSignature). Keep it when storing history. */
  meta?: Record<string, any>;
}

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string | ContentPart[];
  toolCalls?: ToolCall[]; // assistant messages that called tools
  toolCallId?: string; // tool messages
  name?: string; // tool name on tool messages
  isError?: boolean; // tool messages: the tool failed or was refused, and the vendor should be told so
}

export interface ToolSpec {
  name: string;
  description: string;
  parameters: any; // JSON Schema
}

export interface ChatRequest {
  model: string;
  messages: ChatMessage[];
  tools?: ToolSpec[];
  /** Tools listed in the instructions and run through call_tool (stage 6F): a text-only model that names one directly is understood. */
  alsoKnown?: string[];
  /** 'none': the tools are sent (the conversation stays as it was) but the model may not call one. Anthropic only. */
  toolChoice?: 'none';
  temperature?: number;
  maxTokens?: number;
  signal?: AbortSignal;
  /** Thinking level, already fitted to the model by the router (see effort.ts). Undefined when the model has none. */
  effort?: Effort;
  /**
   * Ask for a readable summary of the model's thinking as it goes, where the vendor sends one only when
   * asked (Claude display "summarized", OpenAI reasoning.summary, Gemini includeThoughts). Asked by a caller
   * that shows it (the harness's chat turn); the router keeps it only while the administrator's setting
   * (models_policy.showThinking) is on. Off when left out, so background calls (titles, checks, OCR) do not ask.
   */
  thinkingSummary?: boolean;
  /** Stable id for this conversation. Vendors with automatic prompt caching use it to route repeats of the same prefix to the same cache. */
  cacheKey?: string;
  /** Mark the stable prefix (tools, instructions, earlier turns) as cacheable where the vendor needs explicit markers (Anthropic). */
  cache?: boolean;
  /**
   * One step of this job's conversation. A plan reached through its own tool keeps one process open for
   * the job and sends each step only what is new (cli.ts). Steps of the same job share the key.
   */
  session?: string;
  /**
   * The conversation this step belongs to (stage 6G). When the plan's process that gave the conversation's
   * last answer is still kept, and this request's history is exactly what that answer left, the process
   * carries on with only the new message.
   */
  thread?: string;
  /**
   * The index of the last message before the person's new message (the end of the conversation so far).
   * Anthropic gets a cache mark there, so the next message reads the conversation from the cache; the plan
   * compares the history up to there with what its kept process holds (stage 6G).
   */
  cacheAt?: number;
  /**
   * Who this request is for and why, for the usage count (server/usage). Taken off before an adapter
   * sees the request: it never leaves Sullam.
   */
  use?: { userId: string | null; source: 'you' | 'own'; what: string };
}

export type StreamEvent =
  | { type: 'text'; delta: string }
  | { type: 'reasoning'; delta: string }
  | { type: 'tool_call'; call: ToolCall }
  | {
      type: 'usage';
      inputTokens?: number;
      outputTokens?: number;
      cachedInputTokens?: number;
      cacheWriteTokens?: number;
      /** The model that answered, when the vendor says it was not the one asked (Claude's refusal fallback). */
      model?: string;
      /**
       * Each billed attempt with its own model, when one request ran on more than one (a model declined
       * and another answered). The figures above are the answering attempt's alone.
       */
      parts?: UsagePart[];
    }
  // 'refusal': the model declined to answer (Claude's refusal stop, OpenAI's refusal text).
  | {
      type: 'done';
      stopReason: 'stop' | 'tool_calls' | 'length' | 'refusal' | 'error';
      /** On a refusal: the vendor's reason for it, e.g. "cyber" (Claude's stop_details.category). Null when it gave none. */
      refusalCategory?: string | null;
      /** Another model answered after the one asked declined (Claude's server-side fallback): the last switch. */
      fallback?: Fallback;
    }
  | { type: 'error'; message: string };

export interface UsagePart {
  model: string;
  inputTokens: number;
  outputTokens: number;
  cachedInputTokens: number;
  cacheWriteTokens: number;
}

/** One switch of model inside a request: `from` declined (for `category`, null when the vendor gave none) and `to` carried on. */
export interface Fallback {
  from: string;
  to: string;
  category: string | null;
}

export interface ProviderAdapter {
  kind: ProviderKind;
  label: string;
  /** Stream a chat completion. Must yield exactly one 'done' (or 'error') at the end. */
  chat(conn: Connection, req: ChatRequest): AsyncIterable<StreamEvent>;
  listModels(conn: Connection): Promise<ModelInfo[]>;
  embed?(conn: Connection, model: string, inputs: string[]): Promise<number[][]>;
  /** Speech-to-text for one stretch of audio (OpenAI-style /audio/transcriptions). Times are seconds from the start of this stretch. */
  transcribe?(conn: Connection, model: string, audio: AudioIn, opts?: { lang?: string | null; signal?: AbortSignal }): Promise<Transcript>;
  /** Whether this connection can run a web search of its own (see websearch.ts). */
  searches?(conn: Connection): boolean;
  /** One web search through the provider's own search. */
  search?(conn: Connection, model: string, query: string, opts: WebSearchOpts): Promise<WebSearchOut>;
}

export interface AudioIn {
  buf: Buffer;
  name: string; // file name with extension; servers use it to tell the format
  mime: string;
}

export interface Transcript {
  text: string;
  segments: { start: number; end: number; text: string }[]; // empty when the server gives no timings
  language?: string | null;
  duration?: number | null;
}

export interface Alias {
  id: string;
  name: string; // shown to users, e.g. "Auto", "Arabic drafting", "Fast"
  purpose: 'agent' | 'chat' | 'draft' | 'vision' | 'embed' | 'grader' | 'transcribe';
  connectionId: string;
  model: string;
  maxClass: DataClass; // cannot exceed the connection's maxClass
  isDefault: boolean;
  fallbackAliasId?: string | null;
  owner?: string | null; // personal alias: only its owner may pick it
}

/** What the router hands back so the step log can say which model ran and why. */
export interface RouteDecision {
  alias: Alias;
  connection: Connection;
  model: string;
  reason: string; // "Confidential sources in context → on-box model"
  reasonAr?: string;
}
