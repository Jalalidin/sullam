# Sullam research notes

Compiled 2 Nov 2026 from public web sources, official docs first. "Unverified" marks anything I could not confirm on an official page. Model ids, prices and regional availability change monthly, so re-check them before release.

## 1. Using a user's AI subscription in a third-party product

### 1a. OpenAI: "Sign in with ChatGPT" (SIWC)

- Official program since DevDay, 29 Sep 2026 ([SIWC docs](https://developers.openai.com/siwc); [The New Stack](https://thenewstack.io/sign-in-with-chatgpt/)). The user signs in with ChatGPT, and the app's model calls draw on their plan.
- Open-source apps and apps running on the user's own machine need no approval ([open-source token sharing](https://developers.openai.com/siwc/token-sharing-open-source)). Commercial or hosted apps must apply and receive a client id starting `oaiapp_` ([request a client ID](https://developers.openai.com/siwc/request-client-id)).
- Rules ([SIWC terms](https://openai.com/policies/sign-in-with-chatgpt-terms/)):
  - Tokens stay local, under the user's control.
  - Requests must come from the user's machine, or a remote machine only that user controls.
  - No pooling; one user's subscription may not serve another user's requests.
  - The app may not charge users for SIWC usage.
- Limits ([preview limitations](https://developers.openai.com/siwc/token-sharing-open-source/preview-limitations)): scopes `offline_access resource.invoke chatgpt.tokens.use.direct`; Responses API only, with `store:false` and `stream:true`; no hosted tools (MCP, file search). Business/Enterprise workspaces need admin approval; per-app caps apply; calls stop when the plan allowance runs out.
- Codex's ChatGPT login (CLI, app-server) is documented for Codex only ([Codex auth](https://developers.openai.com/codex/auth)).
- Fit: a shared server in the client's data centre breaks the "user's own machine" rule. Sullam would need OpenAI's commercial approval, plus each Enterprise admin's.

### 1b. Anthropic: Claude subscriptions

- Agent SDK docs: "Unless previously approved, Anthropic does not allow third party developers to offer claude.ai login or rate limits for their products..." ([code.claude.com](https://code.claude.com/docs/en/agent-sdk/overview); [platform.claude.com](https://platform.claude.com/docs/en/agent-sdk/overview)). Allowed routes: `ANTHROPIC_API_KEY`, `CLAUDE_CODE_USE_BEDROCK`, `CLAUDE_CODE_USE_ANTHROPIC_AWS` + `ANTHROPIC_AWS_WORKSPACE_ID` (Claude Platform on AWS), `CLAUDE_CODE_USE_VERTEX` (Google Agent Platform, formerly Vertex AI), `CLAUDE_CODE_USE_FOUNDRY`.
- Claude Code legal page: subscription OAuth is for "ordinary use of Claude Code and other native Anthropic applications", and "Anthropic does not permit third-party developers to offer Claude.ai login or to route requests through Free, Pro, or Max plan credentials on behalf of their users" ([legal and compliance](https://code.claude.com/docs/en/legal-and-compliance)).
- Consumer Terms ban automated or non-human access unless "via an Anthropic API Key" ([Consumer Terms](https://www.anthropic.com/legal/consumer-terms)). Often cited as section 3.7; section number unverified. The Usage Policy governs what Claude is used for; I found no login clause there.
- 2026 enforcement:
  - 9 Jan: clients impersonating Claude Code blocked ([The Register](https://www.theregister.com/software/2026/02/20/anthropic-clarifies-ban-on-third-party-tool-access-to-claude/5014546)).
  - 18-20 Feb: terms clarified to state the ban explicitly (same article; [post by @robzolkos](https://x.com/robzolkos/status/2024125323755884919)).
  - 4 Apr: tools such as OpenClaw moved off subscription limits onto paid "extra usage" ([The Register](https://www.theregister.com/software/2026/04/06/anthropic-closes-door-on-subscription-use-of-openclaw/5222854)).
  - 13 May: Agent SDK credit for subscribers announced; paused 15 Jun ([VentureBeat](https://venturebeat.com/technology/anthropic-reinstates-openclaw-and-third-party-agent-usage-on-claude-subscriptions-with-a-catch)).
  - 7 Oct: Max, Ultra and Team plans get monthly API credits, spent through a Console API key ([Agent SDK with your plan](https://support.claude.com/en/articles/15036540-use-the-claude-agent-sdk-with-your-claude-plan); [monthly API credits](https://support.claude.com/en/articles/17154008-monthly-api-credits-for-max-ultra-and-team-plans)). Plan value now reaches other tools as an API key, not a login.
- Fit: no claude.ai login (Team/Enterprise included) without Anthropic's written approval.

### 1c. xAI: SuperGrok vs API keys

- SuperGrok / X Premium sign-in exists only for named partners (OpenClaw, Hermes, OpenCode, Kilo, Warp, T3 Code), using a device-code flow at `auth.x.ai` / `accounts.x.ai`; the token works on `api.x.ai/v1` ([xAI announcement](https://x.ai/news/grok-opencode); [Hermes guide](https://hermes-agent.nousresearch.com/docs/guides/xai-grok-oauth); [OpenClaw docs](https://docs.openclaw.ai/providers/xai)).
- I found no public OAuth client registration. Some tools reuse the Grok CLI's client id without permission, and some tiers get HTTP 403 ([example PR](https://github.com/gm2211/skim/pull/210)).
- Everyone else: an API key from console.x.ai.

### 1d. Google Gemini

- No approved way for an app to use a user's Google AI Pro/Ultra subscription. Gemini CLI stopped serving Pro/Ultra subscribers on 18 Jun 2026, moving them to Antigravity CLI ([Google Developers Blog](https://developers.googleblog.com/an-important-update-transitioning-gemini-cli-to-antigravity-cli/)); reusing its sign-in elsewhere breaks its terms and has led to bans ([gemini-cli discussion](https://github.com/google-gemini/gemini-cli/discussions/28017)). A forum request for an official program is open; I found no announcement ([forum](https://discuss.ai.google.dev/t/gemini-subscription-access-for-third-party-apps-is-a-sanctioned-program-planned/175577)).
- Gemini API keys: unrestricted "standard" keys rejected since 19 Jun 2026; new keys are restricted "auth keys" ([forum notice](https://discuss.ai.google.dev/t/action-required-restrict-gemini-api-keys-by-june-19-to-avoid-service-disruption/171786)). A full standard-key cutoff was planned for Sep 2026; unverified whether it happened. Gemini API OAuth bills the developer's own Cloud project, not a user subscription ([OAuth](https://ai.google.dev/gemini-api/docs/oauth)); ephemeral tokens are for the Live API only ([ephemeral tokens](https://ai.google.dev/gemini-api/docs/ephemeral-tokens)).
- Vertex AI became Gemini Enterprise Agent Platform on 22 Apr 2026. Auth: Application Default Credentials, service accounts, workload identity federation (preferred outside Google Cloud, no key files), Agent Identity (preview) ([authentication](https://docs.cloud.google.com/gemini-enterprise-agent-platform/machine-learning/authentication)).

### 1e. Enterprise routes and UAE data residency

- **Azure OpenAI (Foundry):** keyless via Entra ID or managed identity, role "Cognitive Services OpenAI User", custom subdomain, `/openai/v1/` path; local keys can be disabled ([keyless](https://learn.microsoft.com/en-us/azure/developer/ai/keyless-connections); [Entra ID](https://learn.microsoft.com/en-us/azure/foundry/foundry-models/how-to/configure-entra-id)).
  - UAE North is its own geography with no UAE Data Zone; in-country processing only with Regional Provisioned (PTU) deployments. A 23 Oct 2026 Microsoft Q&A lists only gpt-4.1 regionally; gpt-6.1-sol is Global only ([Q&A](https://learn.microsoft.com/en-us/answers/questions/6048261/azure-openai-and-azure-ai-speech-in-uae-north-is-a); [Q&A](https://learn.microsoft.com/en-us/answers/questions/5634629/request-for-confirmation-on-data-residency-for-azu)). Get written confirmation from Microsoft.
- **Core42 Sovereign Public Cloud** (Azure-based, UAE): gpt-oss-20b/120b ([Core42](https://www.core42.ai/products/sovereign-public-cloud)).
- **OpenAI direct:** UAE data residency since 25 Nov 2025, with in-country inference at `ae.api.openai.com`; limited models (GPT-5.2 at launch), sales approval, per project ([Middle East AI News](https://www.middleeastainews.com/p/openai-now-offers-inference-residency); [ITP](https://www.itp.net/news/open-ai-chatgpt-store-data-inside-uae)). Current `ae` model list unverified.
- **Amazon Bedrock:** IAM (SigV4, roles) or a Bedrock API key.
  - OpenAI-compatible endpoint: `https://bedrock-runtime.{region}.amazonaws.com/openai/v1/chat/completions` ([Chat Completions](https://docs.aws.amazon.com/bedrock/latest/userguide/inference-chat-completions-mantle.html)). No `/models` on `bedrock-runtime` (`bedrock-mantle` has one). Claude uses the native Messages API at the runtime's `/anthropic` path ([endpoints](https://docs.aws.amazon.com/bedrock/latest/userguide/endpoints.html)).
  - me-central-1 (UAE): Claude only via Global cross-region inference (e.g. `global.anthropic.claude-sonnet-5-5`); data at rest stays in region, processing may not ([AWS blog](https://aws.amazon.com/blogs/machine-learning/introducing-amazon-bedrock-global-cross-region-inference-for-anthropics-claude-models-in-the-middle-east-regions/); [model/region table](https://docs.aws.amazon.com/bedrock/latest/userguide/models-region-compatibility.html)). Nova Pro runs in region; `bedrock-mantle` is absent.
  - Risk: drone strikes damaged me-central-1 from 1 Mar 2026; recovery was still under way in Sep 2026 ([The Register](https://www.theregister.com/off-prem/2026/03/02/aws-says-drones-hit-two-of-its-datacenters-in-uae/4663049); [InfoQ](https://www.infoq.com/news/2026/03/aws-multiaz-conflict-outage/)).
- **Google Agent Platform:** no UAE region; nearest are me-central1 (Doha) and me-central2 (Dammam). No Middle East residency guarantee for generative models; those regions mostly serve embeddings ([locations](https://docs.cloud.google.com/gemini-enterprise-agent-platform/resources/locations); [data residency](https://docs.cloud.google.com/gemini-enterprise-agent-platform/resources/data-residency)).
- **Anthropic API:** `inference_geo` is only `us` or `global` ([data residency](https://platform.claude.com/docs/en/manage-claude/data-residency)).
- **Claude by cloud:** Bedrock serves Claude 5.5 (`anthropic.claude-...`), in the UAE only as `global.` profiles. Agent Platform serves Claude 5.5 (e.g. Opus 5.5) from global, US and EU only ([Opus 5.5](https://docs.cloud.google.com/gemini-enterprise-agent-platform/models/partner-models/claude/opus-5-5)). Microsoft Foundry offers Claude (incl. Opus 5.5) in Global Standard and US DataZone only, with Anthropic as data processor ([Foundry Claude](https://learn.microsoft.com/en-us/azure/foundry/foundry-models/how-to/use-foundry-models-claude); [announcement](https://techcommunity.microsoft.com/blog/azure-ai-foundry-blog/claude-opus-5-5-comes-to-microsoft-foundry-for-long-running-coding-and-knowledge/4558051)). Fable 5.1 on these clouds: unverified.

### Recommended "Connect your AI" design

1. **Admin-managed connections, not personal logins:** Azure OpenAI (Entra/managed identity), OpenAI (project key, optionally a UAE-residency project), Bedrock (IAM role or key), Agent Platform (service account or WIF), Anthropic/Gemini/xAI keys, and any OpenAI-compatible endpoint (vLLM, Ollama, LM Studio, Core42).
2. **Keyless first:** use the identity the client's platform gives the Sullam host. Unavoidable keys live in the client's vault (Azure Key Vault, AWS Secrets Manager, HashiCorp Vault), referenced, never copied into config or logs.
3. **Residency label per connection**, derived from settings: "UAE in-country" (UAE North regional PTU, OpenAI `ae`, local), "UAE at rest, processed globally" (Bedrock global inference), "Outside UAE". Admins can pin a workspace to "UAE in-country or local only"; the router refuses anything else.
4. **Probe on connect:** list models, test streaming and one tool call, record context limits as capabilities for the router.
5. **Per-workspace routing, budgets and audit log** (who, model, connection, tokens; content only where policy allows).
6. **No subscription login on the server.** Personal plans only in the desktop app, where the rules allow them: SIWC for ChatGPT (local-app route, see section 10), the provider's own signed-in tool through ACP for Claude, Grok and Gemini, and Claude plan API credits entered as an ordinary API key.

**Decision for Sullam:** Ship an admin-managed provider registry with keyless cloud identity, vault-held keys, local models and residency labels; offer no ChatGPT, Claude, Grok or Gemini subscription login on the shared server. *Updated 6 Nov 2026:* the desktop app (section 10) runs Sullam on the person's own computer, which is the case OpenAI's local-app rules allow, so it offers "Continue with ChatGPT" there; Claude, Grok and Gemini plans reach Sullam only through the providers' own tools on that computer.

## 2. API facts for the adapters

### OpenAI

- Chat Completions is still supported with no end date announced; Responses is recommended. Assistants API shut down 26 Aug 2026 ([changelog](https://developers.openai.com/api/docs/changelog); [Assistants sunset](https://community.openai.com/t/assistants-api-beta-deprecation-august-26-2026-sunset/1354666)).
- Newer model pages (e.g. `gpt-6.1-sol`, `gpt-6-astra`) say "Tool calling requires the Responses API" ([gpt-6.1-sol](https://developers.openai.com/api/docs/models/gpt-6.1-sol)), so the agent adapter for current OpenAI models must use Responses.
- Current ids ([models](https://developers.openai.com/api/docs/models)): `gpt-6-astra` (flagship), `gpt-6.1-sol`, `gpt-6-sol`, `gpt-6-luna`, `gpt-6.1-terra` (26 Oct 2026).
- Chat Completions tool-call streaming ([function calling](https://developers.openai.com/api/docs/guides/function-calling)): fragments arrive in `choices[0].delta.tool_calls[]` keyed by `index`; the first fragment per index carries `id`, `type:"function"`, `function.name`; later ones append `function.arguments` text; the stream ends with `finish_reason:"tool_calls"`. Responses streams arguments as `response.function_call_arguments.delta` for a function-call item identified by `call_id`.
- `GET /v1/models` lists what the org/project can call; discover rather than hard-code.

### Anthropic Messages API

- Headers: `x-api-key`, `anthropic-version: 2023-06-01` (still current); optional features via `anthropic-beta`.
- Tool-call stream ([streaming](https://platform.claude.com/docs/en/build-with-claude/streaming)): `message_start` -> `content_block_start` (block `type:"tool_use"` with `id`, `name`, `input:{}`) -> `content_block_delta` with `delta.type:"input_json_delta"` and `partial_json` (concatenate per block `index`, parse at `content_block_stop`) -> `message_delta` (`stop_reason:"tool_use"`) -> `message_stop`. `ping` can appear anywhere; ignore unknown events. Eager (fine-grained) input streaming skips JSON validation, so arguments may be invalid ([fine-grained tool streaming](https://platform.claude.com/docs/en/agents-and-tools/tool-use/fine-grained-tool-streaming)).
- `GET /v1/models` and `/v1/models/{id}` return `max_input_tokens`, `max_tokens`, `capabilities` (added 18 Mar 2026) ([models API](https://docs.anthropic.com/en/api/models)).
- Current ids ([Anthropic models.md](https://github.com/anthropics/skills/blob/main/skills/claude-api/shared/models.md)): `claude-fable-5-1` ($10/$50 per M in/out), `claude-opus-5-5` ($4/$20), `claude-sonnet-5-5` ($2/$10), `claude-haiku-5-5`; 1M context, 128K output. Haiku 4.5 is legacy. Confirm per account via `/v1/models`.

### Gemini API

- Google recommends the Interactions API (`POST /v1beta/interactions`, GA 22 Jun 2026); `generateContent` is "legacy" but fully supported ([migration guide](https://ai.google.dev/gemini-api/docs/migrate-to-interactions)).
- Streaming: `POST https://generativelanguage.googleapis.com/v1beta/models/{model}:streamGenerateContent?alt=sse`, header `x-goog-api-key`. Each SSE `data:` is a complete `GenerateContentResponse`; no `[DONE]` marker ([API reference](https://ai.google.dev/api/generate-content)).
- Tools ([function calling](https://ai.google.dev/gemini-api/docs/function-calling)): `tools:[{functionDeclarations:[{name, description, parameters | parametersJsonSchema}]}]`; `toolConfig.functionCallingConfig.mode` = `AUTO` | `ANY` | `NONE` | `VALIDATED`. The model returns `functionCall:{id, name, args}` (args is an object); reply in a user turn with `functionResponse:{id, name, response:{...}}`.
- Gemini 3 thought signatures must be sent back on their parts or the call fails with 400. The dummy `skip_thought_signature_validator` bypasses the check for history Sullam injects. On the OpenAI-compatible endpoint the signature is at `tool_calls[].extra_content.google.thought_signature` ([thought signatures](https://ai.google.dev/gemini-api/docs/thought-signatures)).
- OpenAI-compatible base URL: `https://generativelanguage.googleapis.com/v1beta/openai/` (Chat Completions, not Responses) ([OpenAI compatibility](https://ai.google.dev/gemini-api/docs/openai)).
- Ids ([models](https://ai.google.dev/gemini-api/docs/models)): `gemini-3.8-flash` (GA 2 Sep 2026), `gemini-3.6-flash`, `gemini-3.5-flash-lite`, `gemini-3.1-pro-preview` (no stable Pro yet). A "Gemini 4" model mentioned on Wikipedia could not be verified on the API.
- Embeddings: `gemini-embedding-001` (text); `gemini-embedding-2` (GA 22 Apr 2026) embeds text, image, video, audio and PDF in one space, 128-3,072 dims, 8,192 tokens, no `task_type` ([Gemini Embedding 2](https://ai.google.dev/gemini-api/docs/models/gemini-embedding-2)). On Agent Platform it is served only from `global`, `us`, `eu` via `:embedContent` ([Agent Platform](https://docs.cloud.google.com/vertex-ai/generative-ai/docs/models/gemini/embedding-2)), not the Middle East.

### xAI

- `https://api.x.ai/v1`, OpenAI-compatible; Responses recommended, Chat Completions listed as legacy ([quickstart](https://docs.x.ai/developers/quickstart); [legacy endpoints](https://docs.x.ai/developers/rest-api-reference/inference/legacy)). The Anthropic-compatible `/v1/messages` is deprecated; don't build on it.
- Ids ([models](https://docs.x.ai/developers/models)): `grok-4.7` (500K context), `grok-4.6`, `grok-4.5`.

### Local servers

- **Ollama:** `http://localhost:11434/v1` with tools and streaming; `/v1/responses` since v0.13.3; Anthropic-compatible endpoint too ([OpenAI compat](https://docs.ollama.com/api/openai-compatibility); [Anthropic compat](https://docs.ollama.com/api/anthropic-compatibility)). Streamed tool calls arrive whole in one chunk; past bugs include every call at `index:0` and dropped calls ([issue 12557](https://github.com/ollama/ollama/issues/12557)). Native `/api/chat` is the fallback. Sullam reads `num_ctx` from `/api/show` on that same host (4,096 when the server names none) and does not assume 16,000.
- **vLLM:** tools only with `--enable-auto-tool-choice --tool-call-parser <hermes|llama3_json|mistral|qwen3_xml|...>` matched to the model; `tool_choice` = `auto` | `required` | `none` | named ([vLLM tool calling](https://docs.vllm.ai/en/latest/features/tool_calling/)).
- **LM Studio:** `http://localhost:1234/v1` serves chat completions, responses and embeddings with streamed tool calls ([tools](https://lmstudio.ai/docs/developer/openai-compat/tools)); Anthropic-compatible `POST /v1/messages` since v0.4.1, base URL without `/v1` ([Anthropic compat](https://lmstudio.ai/docs/developer/anthropic-compat)).

**Decision for Sullam:** Four adapters: OpenAI Responses (OpenAI, Azure, xAI, LM Studio); Anthropic Messages (Anthropic, Bedrock `/anthropic`, Agent Platform, Foundry); native Gemini `generateContent` with thought-signature round-trip; Chat Completions (vLLM, Ollama, Bedrock OpenAI endpoint, Gemini compat). Discover models via `/v1/models`; tolerate tool-call deltas that arrive whole or share an index.

## 3. Small Google embedding models for image search

The model the user remembers is most likely **EmbeddingGemma 2** (6 Oct 2026) ([Google blog](https://blog.google/innovation-and-ai/technology/developers-tools/embeddinggemma-2/); [developer guide](https://developers.googleblog.com/embeddinggemma-2-the-developer-guide/)); if heard of before October, SigLIP 2.

| Model | Params | Licence | Image+text space | Arabic | Transformers.js repo | Quantized size | Transformers.js v3? |
|---|---|---|---|---|---|---|---|
| EmbeddingGemma 2 | 740M: 270M text + 170M vision + 300M audio (text+image ~440M) | Apache 2.0 | Yes; 768-d, truncatable to 512/256/128; 8K ctx | 100+ langs; Arabic-dialect rows in tech report; no Arabic image-retrieval score found | `onnx-community/embeddinggemma-2-ONNX` | q4: text 175 MB, vision 109 MB, audio 189 MB | **No**, needs >= 4.3.1 |
| SigLIP 2 | Vision tower B 86M, L 303M, So400m, g 1B; base-224 ~0.4B total (256k vocab) | Apache 2.0 | Yes | Gemma multilingual tokenizer, ~10% non-English data; text max 64 tokens, lower-cased; no Arabic score | `onnx-community/siglip2-base-patch16-224-ONNX` | int8 vision ~95 MB (fp32 1.5 GB); q4 unverified | Yes (SigLIP classes) |
| EmbeddingGemma 300m | 308M | Gemma terms, gated | Text only | 100+ langs | `onnx-community/embeddinggemma-300m-ONNX` | q4 ~197 MB (no fp16) | Yes (min version unverified) |

Others: **TIPS/TIPSv2** (Apache 2.0, B/14 ~86M+110M, no ONNX build) ([repo](https://github.com/google-deepmind/tips)); **MedSigLIP** (~878M, HAI-DEF terms, medical) ([card](https://huggingface.co/google/medsiglip-448)); **Gemma 3n/Gemma 4 vision encoders** are not trained for image-text matching, so unsuitable; **MobileCLIP/MobileCLIP2** (Apple, `Xenova/mobileclip_s0`, `plhery/mobileclip2-onnx`) are research-only licensed. Sources: [EmbeddingGemma 2 card](https://huggingface.co/google/embeddinggemma-2), [its ONNX repo](https://huggingface.co/onnx-community/embeddinggemma-2-ONNX), [SigLIP 2 blog](https://huggingface.co/blog/siglip2), [paper](https://arxiv.org/abs/2502.14786), [SigLIP 2 ONNX](https://huggingface.co/onnx-community/siglip2-base-patch16-224-ONNX), [EmbeddingGemma 300m ONNX](https://huggingface.co/onnx-community/embeddinggemma-300m-ONNX).

EmbeddingGemma 2 notes: fp16 yields NaN (use q4, q8 or fp32); prompts `task: search result | query: ...` and `title: none | text: ...`. It needs Transformers.js 4.3.1+ ([release](https://github.com/huggingface/transformers.js/releases/tag/4.3.1)); v4 (30 Mar 2026) requires Node 20+ and ships tokenizers as a separate package ([v4 blog](https://huggingface.co/blog/transformersjs-v4)).

**Multilingual text (Arabic + English), ONNX for Transformers.js**

| Model | Repo | Dims / ctx | Weights | Licence | Notes |
|---|---|---|---|---|---|
| EmbeddingGemma-300m | `onnx-community/embeddinggemma-300m-ONNX` | 768 / 2K | q4 ~197 MB | Gemma, gated | Strong; gated download complicates offline installs |
| multilingual-e5-small | `Xenova/multilingual-e5-small` | 384 / 512 | int8 118 MB (q4 file is 399 MB) | MIT | Fast CPU default; `query:`/`passage:` prefixes |
| multilingual-e5-base | `Xenova/multilingual-e5-base` | 768 / 512 | size unverified | MIT | Middle ground |
| bge-m3 | `Xenova/bge-m3` | 1024 / 8K | int8 ~570 MB | MIT | Best Arabic RAG retrieval in [arXiv 2506.06339](https://arxiv.org/abs/2506.06339) |
| Qwen3-Embedding-0.6B | `onnx-community/Qwen3-Embedding-0.6B-ONNX` | <=1024 / 32K | fp32 ~2.4 GB; fp16/q8 only | Apache 2.0 | Heavy on CPU |

**Recommendation:** Upgrade to Transformers.js 4.3.1+ and run EmbeddingGemma 2 text + vision (q4, ~284 MB): one 768-d index for text-to-image, image-to-image and Arabic/English text, Apache 2.0, no gated download. If Sullam must stay on v3: SigLIP 2 base-patch16-224 (int8) for images, with short lower-cased queries and Arabic tested first; `Xenova/bge-m3` for text quality, or `Xenova/multilingual-e5-small` on small hosts. Skip Qwen3-0.6B (no q4) and EmbeddingGemma-300m (gated, superseded).

**Decision for Sullam:** Plan the Transformers.js 4.3.1+ upgrade and standardise on EmbeddingGemma 2 (q4 text + vision); until then use SigLIP 2 base for images and bge-m3 (e5-small on small hosts) for text. Validate on ~50 real Arabic/English queries per client before locking in.

## 4. Agent harness best practice (2026)

- **Tool design:** few, namespaced, well-documented tools with short, readable outputs; make misuse hard ("poka-yoke": absolute paths, enums, validated args); improve tools against evals ([Writing tools for agents](https://www.anthropic.com/engineering/writing-tools-for-agents)). Start with the simplest pattern (single call, then workflows like routing or orchestrator-workers) and add autonomy only when it pays off ([Building effective agents](https://www.anthropic.com/engineering/building-effective-agents)).
- **Approvals:**
  - OpenAI Agents SDK: `needs_approval` per tool; the run pauses, state serialises as `RunState`, then resumes on approve/reject ([human in the loop](https://openai.github.io/openai-agents-python/human_in_the_loop/)).
  - Codex app-server: JSON-RPC over stdio or WebSocket, thread -> turn -> item; the server asks the client via `item/commandExecution/requestApproval` and `item/fileChange/requestApproval`, scoped to a turn or session ([app-server](https://developers.openai.com/codex/app-server); [Unlocking the Codex harness](https://openai.com/index/unlocking-the-codex-harness/)).
  - DeepSeek Harness "dsh" (MIT, developer preview since 13 Aug 2026, "everything is a plugin"): sandbox and approval are separate settings (presets from workspace-write + ask to danger-full-access); policy decisions only tighten, so a later rule cannot reopen a denied call ([deepseek-harness](https://github.com/deepseek-ai/deepseek-harness); [Habr review](https://habr.com/en/articles/1070958/)).
- **Context and memory:** treat context as a budget: compaction, structured notes outside the window, sub-agents with clean contexts returning condensed results ([context engineering](https://www.anthropic.com/engineering/effective-context-engineering-for-ai-agents)). OpenAI offers sessions (SQLite, Redis, others) and `OpenAIResponsesCompactionSession` ([cookbook](https://developers.openai.com/cookbook/examples/agents_sdk/building_reliable_agents_memory_compaction)); Codex emits a `contextCompaction` item. dsh compaction is a plugin that prunes old tool results, then summarises, never model-invoked; dsh has no built-in memory.
- **Long-running work and sub-agents:**
  - Anthropic: an initializer agent writes `init.sh`, `claude-progress.txt` and `feature_list.json` (all features failing); each later session does one feature, tests, logs progress, commits ([long-running harnesses](https://anthropic.com/engineering/effective-harnesses-for-long-running-agents)).
  - dsh spawns and forks sub-agents. dsh-superagent-prototype (MIT research prototype, 31 Oct 2026): a resident Router takes all human input and only dispatches; isolated Workers each run one ticket with an immutable Mandate and report via the Router; a Watchdog checks progress; a web panel shows only what needs a person; auto-merge off by default; goal is minimal human attention ([repo](https://github.com/deepseek-ai/dsh-superagent-prototype); [MarkTechPost](https://www.marktechpost.com/2026/11/01/deepseek-dsh-superagent-router-worker-coding-agent/)).
- **Evals:** build them early from real tasks; grade outcomes by code where possible, by model where not; read transcripts; re-run on every model or prompt change ([Demystifying evals](https://anthropic.com/engineering/demystifying-evals-for-ai-agents)).

### MCP (Streamable HTTP)

Current revision is **2026-07-28**; the previous is 2025-11-25 ([changelog](https://modelcontextprotocol.io/specification/2026-07-28/changelog); [release post](https://blog.modelcontextprotocol.io/posts/2026-07-28/)).

- **2025-11-25** ([transports](https://modelcontextprotocol.io/specification/2025-11-25/basic/transports)): one endpoint (e.g. `/mcp`); client POSTs JSON-RPC with `Accept: application/json, text/event-stream`; server replies JSON or SSE.
  1. `initialize` `{protocolVersion, capabilities, clientInfo}` -> `{protocolVersion, capabilities (tools), serverInfo}`; server may return `MCP-Session-Id`.
  2. Client sends `notifications/initialized` (server replies 202).
  3. Later requests carry `MCP-Protocol-Version: 2025-11-25` and the session id if issued.
  4. `tools/list` (cursor paging) -> tools with `name`, `description`, `inputSchema` (optional `outputSchema`, `annotations`); `tools/call` `{name, arguments}` -> `{content[], structuredContent?, isError}`.
  Validate `Origin`; bind to localhost when local.
- **2026-07-28** ([versioning](https://modelcontextprotocol.io/specification/2026-07-28/basic/versioning)): stateless, so no `initialize` and no `Mcp-Session-Id`. Each request carries `_meta` with `io.modelcontextprotocol/protocolVersion` and `clientCapabilities`; on HTTP, `MCP-Protocol-Version` must match it. New `Mcp-Method` and `Mcp-Name` headers; servers must implement `server/discover`; SSE resumability and the GET stream are removed. Dual-era servers can still answer `initialize`. TypeScript SDK v2: `@modelcontextprotocol/server@^2.2.0`.

### A2A

- v1.0.0 (12 Mar 2026), now under the AAIF. Agent card at `/.well-known/agent-card.json` (was `agent.json` in v0.2.5) ([spec](https://a2a-protocol.org/latest/specification/); [discovery](https://a2a-protocol.org/latest/topics/agent-discovery)).
- Required: `name`, `description`, `version`, `capabilities`, `defaultInputModes`, `defaultOutputModes`, `supportedInterfaces[]` (`url`, `protocolBinding` = `JSONRPC` | `GRPC` | `HTTP+JSON`, `protocolVersion`), `skills[]` (`id`, `name`, `description`, `tags`). Optional JWS `signatures`.

**Decision for Sullam:** Approvals as server-to-client requests, separate from sandbox settings, with deny decisions final; plugin compaction that prunes tool output before summarising; progress files and immutable-mandate tickets for long jobs; sub-agents in isolated contexts; evals from day one. Expose tools via a dual-era MCP server (2026-07-28 + 2025-11-25) and publish an A2A v1 agent card.

## 5. Local speech

**Speech recognition (Arabic + English)**

- **Jais-ASR** (IFM/MBZUAI, 15 Oct 2026, Apache 2.0): 22.85% WER on the Open Universal Arabic ASR leaderboard (self-reported); handles Arabic-English code-switching; ~11.4 GB bf16, needs a GPU ([model](https://huggingface.co/IFM/Jais-ASR); [blog](https://ifm.ai/blog/jais-asr/)).
- **Cohere Transcribe Arabic** (Jul 2026, 2B, Apache 2.0): 25.87 WER, fast; community int8 build ~2.35 GB ([model](https://huggingface.co/CohereLabs/cohere-transcribe-arabic-07-2026)).
- **Whisper large-v3-turbo** (MIT): ~40 WER on that benchmark (large-v3 ~36.9) ([paper](https://arxiv.org/abs/2412.13788)), but strong English, 99 languages and ready Transformers.js weights.
- Ruled out: Distil-Whisper large-v3 variants are English-only; NVIDIA Canary's open release has no Arabic; Omnilingual ASR is overtaken on Arabic.
- **Transformers.js repos:** `onnx-community/whisper-large-v3-turbo` and `onnx-community/whisper-large-v3-turbo_timestamped` (word timestamps have known bugs) ([repo](https://huggingface.co/onnx-community/whisper-large-v3-turbo_timestamped)). Node has no built-in audio decoding: convert to 16 kHz mono `Float32Array` (e.g. ffmpeg), then pass `language`, `task:"transcribe"`, `chunk_length_s:30`. I found no Transformers.js build of Jais-ASR or Cohere Transcribe; run them as a Python GPU sidecar.

**Text-to-speech with Arabic**

- **SILMA TTS:** 150M, Apache 2.0, Modern Standard Arabic + English ([HF blog](https://huggingface.co/blog/silma-ai/opensource-arabic-english-text-to-speech-model)).
- **Chatterbox Multilingual v3** (Resemble AI): MIT, 0.5B, 25 languages incl. Arabic, watermark on by default; ONNX at `onnx-community/chatterbox-multilingual-ONNX` (Transformers.js support in Node unverified); voice cloning needs policy controls ([Resemble](https://www.resemble.ai/resources/chatterbox-multilingual-v3-tts-with-embedded-watermarking-for-25-languages)).
- **Habibi-TTS:** Arabic dialects; some checkpoints, including UAE, are CC-BY-NC-SA ([GitHub](https://github.com/SWivid/Habibi-TTS)).
- Non-commercial only: MMS-TTS Arabic (`Xenova/mms-tts-ara`, CC-BY-NC) and XTTS v2 (Coqui Public Model Licence).

**Decision for Sullam:** Whisper large-v3-turbo via Transformers.js in Node as the offline baseline, plus a Jais-ASR GPU sidecar where the client has a GPU and Arabic accuracy matters. TTS: SILMA for MSA + English; Chatterbox Multilingual (watermark on) for more voices; no non-commercial models.

## 6. Proactive agents (主动式 AI)

**What shipped products do**

- **Meta Muse** (8 Sep 2026): a personal agent that plans on its own, keeps working after the app is closed and comes back for sign-off. It runs in a "Muse Secure VM" ([launch](https://about.fb.com/news/2026/09/introducing-muse-personal-ai-agent/); [safety post](https://research.meta.ai/blog/security-and-safety-for-ai-agents-our-approach-with-muse)). Secondary coverage says it confirms before sending email or buying, with a "Sentinel" layer gating outbound actions ([Axios](https://www.axios.com/2026/09/08/meta-debuts-muse-personal-ai-agent)). Critics point out that an "Always allow" answer persists.
- **OpenClaw heartbeat:** the agent wakes every N minutes (for example 30m) inside `activeHours` and works through a `HEARTBEAT.md` checklist. If nothing needs attention it replies `HEARTBEAT_OK` and the message is dropped, so people only hear about real findings ([docs](https://github.com/openclaw/openclaw/blob/main/docs/gateway/heartbeat.md)).
- **ChatGPT Pulse** (Sep 2025): 5–10 cards researched overnight and ready in the morning. Thumbs up/down and a "curate" control shape the next day's cards ([OpenAI](https://openai.com/index/introducing-chatgpt-pulse/)).
- **Grok Automations / Tasks:** scheduled or email-triggered prompts; each run is saved as a conversation and can be paused, resumed and edited. Reported for July 2026 by third parties only ([MindStudio](https://www.mindstudio.ai/blog/grok-automations-scheduled-tasks-email-triggers)).
- **Claude Tag** (Slack, June 2026, beta): triggers on messages, webhooks and clocks, works asynchronously, and is reported to be about 30% better at deciding when to jump in ([TechTimes](https://www.techtimes.com/articles/319668/20260703/claude-tag-deep-dive-proactive-triggers-async-execution-are-what-make-it-agent-not-chatbot.htm); [VentureBeat](https://venturebeat.com/orchestration/anthropics-new-claude-tag-update-lets-its-slack-agent-read-the-full-conversation-and-jump-in-unprompted)).
- **LangChain ambient agents:** three ways to involve a person: *notify* (FYI), *question* (ask for missing input) and *review* (approve, edit or reject an action). The person is "on the loop" rather than in it ([intro](https://www.langchain.com/blog/introducing-ambient-agents); [UX for agents: ambient](https://www.langchain.com/blog/ux-for-agents-part-2-ambient)).
- **Microsoft Copilot Studio:** event triggers and autonomous agents exist ([triggers](https://learn.microsoft.com/en-us/microsoft-copilot-studio/authoring-triggers-about)) but are listed as unavailable in GCC and GCC High ([US Government](https://learn.microsoft.com/en-us/microsoft-copilot-studio/requirements-licensing-gcc)). That gap is where an installed, government-grade product can compete.

**What the research says**

- **CHI 2025** (Pu et al.): proactive help in a coding tool felt more disruptive than help on request, but presence indicators and context reduced that; timing should follow interruption-management principles ([arXiv 2502.18658](https://arxiv.org/abs/2502.18658)).
- **Bui & Evangelopoulos:** three levels (reactive, scheduled, situation-aware). A good proactive agent surfaces the right insight with its evidence, stays silent otherwise, and adapts after feedback ([arXiv 2605.06717](https://arxiv.org/abs/2605.06717)).
- **Harari & Amir:** unsolicited help raised self-threat and lowered adoption; offering help and acting automatically were rated about equally threatening ([arXiv 2509.09309](https://arxiv.org/abs/2509.09309)).

**How Sullam maps these**

| Pattern | Sullam |
|---|---|
| Heartbeat + `HEARTBEAT_OK` | Watch rounds on each desk; the briefing says what was looked at and "kept N quiet", with reasons |
| Pulse morning cards + feedback | Weekday 07:30 "Sullam noticed" briefing; Approve, Always do this, Discuss, Not now and Never for this on the cards |
| Notify / question / review | Watch modes `notify`, `ask` and `do` (draft-and-hold) |
| Muse confirmation + Sentinel | Guard order: emergency stop → proactivity switch → the installation's cap → the check's ladder rung and mode → grants. Sends are above every cap, so they always wait for a person |
| "Always allow" persisting | "Always do this" grants cover one check and one kind of step, never lift the cap, and are listed and revocable in Admin → Proactivity |
| Self-threat research | Evidence and a policy citation on each card, easy "Not now", and tuning suggestions instead of silent behaviour changes |
| CHI interruption findings | Push only for high severity, quiet hours 20:00–07:00, a budget of 3 pushes a day; everything else waits for the briefing |

**Screens borrowed from Muse and others**

Meta's design write-up ([How We Designed Muse](https://introducing.muse.ai/); [product page](https://ai.meta.com/muse/)) says Muse is proactive by default and people can switch that off, turn it down or turn it up. To avoid "banner blindness" it asks only before critical actions such as sending an email or buying, and approvals are fixed, structured cards rather than free text. It works on a schedule and when relevant events happen, and tells people only when something is new or needs them. The screens on that page show:

| Muse screen | What it shows | Sullam |
|---|---|---|
| Agent profile | Avatar, a live status line ("Checking price") and four tabs | The orb on the rail (watching, working, waiting, off, stopped) and its panel with Today, Next, Access and Memory |
| Today | Each item with its current step and time; a stop button on the running one | Today tab, with a stop button for running jobs |
| Goals | A "Tracking" list ("draft is ready for approval", "10 days out") above the goals | "Tracking" and "Done for you today" on the Home briefing |
| Ideas | "I can…" cards, each with a short plan | "Sullam noticed" cards, each with its evidence and a policy citation |
| Checkout approval | "Veda wants to place an order", a preview, Deny / Allow | Approval cards with a preview of the draft, Approve (⌘↵ / Ctrl+↵), Not now, Always do this and Discuss |
| Memory files | Readable and editable in Settings | Memory tab: lessons and threshold changes, each linked to where it came from |
| Personalisation | People name and style their agent | Not copied: in a client install the organisation's branding names the agent |

Two more come from tools we use every day: the coding agents' "Yes, draft it ⌘↵ / Not now" follow-up card (the keyboard hint on Sullam's approval cards) and the background-task list in their side panels (the Today tab).

**Decision for Sullam:** Proactivity is configured per desk in `watch/<desk>.yaml` and is rule-based plus simple patterns, so every finding can be explained and dry-run before it goes live. Sullam may draft on its own, but anything that leaves the organisation stops at a person, capped by the installation's autonomy setting and the emergency stop. People's answers feed tuning suggestions that an owner applies, rather than the agent quietly changing its own thresholds. The briefing, not notifications, is the default channel. Initiative itself is optional: each installation sets a ceiling (Off, Suggest or Autonomous), administrators choose within it and can turn desks off one by one, each person decides whether everything, only the briefing or nothing reaches them, and self-improvement can be switched off without losing lessons already adopted.

## 7. Token efficiency

**What the vendors and research say**

- **Prompt caching (Anthropic).** Mark the end of the stable part of a request with
  `cache_control`; later requests that start with exactly the same tools, system prompt and
  messages read it from the cache at a fraction of the normal input price, and writing the cache
  costs a little more than normal input ([prompt caching](https://platform.claude.com/docs/en/build-with-claude/prompt-caching)).
- **Prompt caching (OpenAI).** Automatic for long prompts, on an exact prefix match; a
  `prompt_cache_key` helps route repeats of the same prefix to the same cache, and cached input is
  billed at a discount ([prompt caching](https://developers.openai.com/api/docs/guides/prompt-caching)).
- **Observation masking.** In software-engineering agents, replacing older tool output with a short
  placeholder (keeping the latest turns) cost about half as much as keeping everything and solved
  as many tasks as having a model summarise the history, at lower cost than summarising
  ([The Complexity Trap](https://arxiv.org/abs/2508.21433)).

**Decision for Sullam:** Keep the start of every request identical from turn to turn (sorted tool
list, stable system prompt) so both vendors can cache it; send a desk's job only its own module's
create and update tools; shorten older conversation history; and mask tool results from earlier
turns once a job's results grow past about 24,000 characters, rather than summarising with another
model call. Each job records what it sent, what it would have sent without the saver and what the
vendor reported as cached. Measured on the demo: −16% input tokens on a desk conversation of eight
questions, −1% off-desk (see `docs/OPERATIONS.md`). The saver can be switched off
(`SULLAM_TOKEN_SAVER=false`) to measure the difference.

## 8. Linking other agents and custom model APIs

**Protocols and products**

- **Agent Client Protocol (ACP)**, version 1: JSON-RPC over the standard input and output of a
  program the client starts. The client sends `initialize` (stating which file and terminal
  abilities it offers), opens a session and sends prompts; the agent streams messages and tool
  calls back and asks the client with `session/request_permission` before acting ([tool
  calls](https://agentclientprotocol.com/protocol/v1/tool-calls)). A public registry lists ready
  adapters, including Claude Code, Codex and Gemini CLI ([registry](https://github.com/agentclientprotocol/registry)).
- **A2A** v1: agent cards and tasks between organisations (see section 4) ([spec](https://a2a-protocol.org/latest/specification/)).
- **Agent gateways with an OpenAI-style API.** OpenClaw's gateway can expose its agent as a Chat
  Completions endpoint behind a token ([OpenClaw HTTP API](https://docs.openclaw.ai/gateway/openai-http-api)),
  and Hermes Agent has an API server of the same shape ([Hermes API server](https://hermes-agent.nousresearch.com/docs/user-guide/features/api-server)).
- **Workflow tools** (n8n, Dify, Flowise) take a JSON request on a webhook and return JSON.

**Decision for Sullam:** Every outside agent becomes one tool for Sullam's agent and passes the
same policy checks as any other tool: a residency, a highest data class, the desks and roles that
may use it, a risk level and an optional "ask first". Local ACP agents are declared by IT in
`sullam.config.yaml`, never from the browser. Sullam offers them no file or terminal access of its
own, gives each job its own working folder, and puts every permission they ask for to a person.
Work that arrives over A2A or MCP is never passed on to another outside agent, so agents cannot
loop. For model servers with their own request format, "Any HTTP model API" takes a JSON body
template and the place of the answer in the reply, streams plain JSON, server-sent events or one
JSON object per line, and describes tools in the instructions so even a model without tool support
can search the Library. Known limits: ACP v1 only, A2A without streaming, and cloud-based ACP
adapters send their input to their vendor.

## 9. Reading scans and recordings

**Text recognition (OCR), Arabic and English**

- **KITAB-Bench** (Arabic OCR benchmark): vision-language models beat classic OCR engines by a wide
  margin on character error rate, but the best model on PDF-to-Markdown, Gemini-2.0-Flash, reached
  only about 65% ([paper](https://arxiv.org/pdf/2502.14949)).
- **Newer open models.** Reported Arabic error rates depend heavily on the test set: dots.ocr about
  WER 0.39 and CER 0.28, Qwen3-VL CER 0.361, and PaddleOCR-VL (0.9 billion parameters) 0.634 ([Misraj
  comparison](https://misraj.ai/en/blogs/best-arabic-ocr-models-2026); [Arabic, English and French OCR
  study](https://arxiv.org/html/2610.25235v1); [PaddleOCR-VL](https://arxiv.org/pdf/2510.14528)).
- **Falcon-OCR-Arabic** and **Falcon-ASR** from TII were announced ([OCR](https://huggingface.co/blog/tiiuae/falcon-ocr-arabic);
  [ASR](https://huggingface.co/blog/tiiuae/falcon-asr)); I could not confirm downloadable weights for
  either.
- **Tesseract** runs fully offline. tesseract.js v7 needs `langPath` pointed at local language files
  to avoid fetching them from the internet ([v7 release](https://github.com/naptha/tesseract.js/releases/tag/v7.0.0);
  [local installation](https://github.com/naptha/tesseract.js/blob/master/docs/local-installation.md)).

**Speech-to-text servers** (in addition to section 5)

- **Qwen3-ASR** (Apache 2.0) can be served with vLLM ([repo](https://github.com/QwenLM/Qwen3-ASR)), and
  vLLM exposes an OpenAI-style `/v1/audio/transcriptions` endpoint ([vLLM speech-to-text](https://docs.vllm.ai/en/latest/serving/online_serving/speech_to_text/)).
- **Speaches** (MIT) is an OpenAI-compatible speech server built on faster-whisper ([repo](https://github.com/speaches-ai/speaches)).
- Transformers.js v3 does not detect the spoken language: left alone, Whisper there assumes
  English and turns Arabic speech into English-sounding nonsense. Sullam scores the candidate
  languages on the first 30 seconds (one decoder step), then transcribes in the winner.

**Decision for Sullam:** Two engines for each job, chosen by an administrator. Built in: Tesseract
(Arabic and English) for scans, and Whisper (small by default, large-v3 turbo when its folder is
present) for recordings, both on the server with no internet. Through the model router: a vision
model for difficult Arabic scans, and a speech model the client runs (vLLM with Qwen3-ASR or
Jais-ASR, Speaches) or buys. The router never sends a file to a model not cleared for its
classification, so Confidential and Secret files stay on cleared engines. In a mixed PDF only pages
without text are recognised. All text read this way is marked "machine-read" with the engine and
its confidence, because names are where these engines fail (Whisper heard "Sufra" as "Suffer a"
in the demo).

## 10. Desktop app and personal sign-in

**Why a desktop app changes the sign-in picture**

- **ChatGPT.** OpenAI's SIWC rules allow an app running on the user's own machine to use that
  user's plan, and open-source or locally hosted apps need no approval; commercial or hosted apps
  need a client id starting `oaiapp_` ([SIWC docs](https://developers.openai.com/siwc);
  [open-source token sharing](https://developers.openai.com/siwc/token-sharing-open-source)). A
  desktop Sullam running its own server on `127.0.0.1` for one person fits the first case. Sullam
  follows the guide: PKCE in the system browser, a loopback callback, an ID token checked against
  OpenAI's keys, the `chatgpt.tokens.use.direct` scope, and Responses calls with `store:false` and
  streaming. The connection stays personal (Internal data at most, never shared, never picked by
  automatic routing). A commercial release should still apply for a client id. The tool-call format
  for plan-backed calls has not been checked against a real sign-in.
- **Claude.** Anthropic does not allow other apps to sign in with Free, Pro or Max plans ([legal
  and compliance](https://code.claude.com/docs/en/legal-and-compliance)), and that holds on the
  desktop too. Routes that remain: an API key or Console sign-in, plan API credits spent through a
  Console key (section 1b), or Claude Code itself, already signed in on the computer, reached
  through ACP. Claude Code's own terms then apply to its use.
- **Grok.** xAI's Grok Build is xAI's own coding agent with its own "Sign in with Grok"; the official
  overview says it supports ACP ([Grok Build overview](https://docs.x.ai/build/overview)). The exact
  command Sullam starts, `grok agent stdio`, comes from third-party write-ups, not xAI's docs.
- **Gemini.** No plan sign-in for other apps (section 1d). Gemini CLI speaks ACP (`--acp`) and is
  listed in the ACP registry ([registry](https://github.com/agentclientprotocol/registry)); Sullam
  can use it if it is installed and signed in.
- **Codex** (ChatGPT plan or API key) and **Claude Code** are reached through the ACP adapters in
  the same registry. goose and opencode are found the same way.

**Electron security points used** ([Electron security checklist](https://www.electronjs.org/docs/latest/tutorial/security))

- Context isolation and the renderer sandbox on, Node integration off, no `<webview>`.
- Only the app's own origin is loaded; new windows and other origins go to the system browser, and
  only `http` and `https` links are opened there.
- A permission handler that grants only what Sullam uses, only to its own origin.
- Every message from a page is checked against the window that sent it.
- A custom URL scheme (`sullam://`) that accepts only in-app paths.

**Fuses** ([Electron fuses](https://www.electronjs.org/docs/latest/tutorial/fuses); [Electron Forge
fuses plugin](https://www.electronforge.io/config/plugins/fuses)). Fuses are switches baked into the
Electron binary at package time. The checklist recommends turning off `RunAsNode`,
`EnableNodeOptionsEnvironmentVariable` and `EnableNodeCliInspectArguments`, and turning on ASAR
integrity, so a signed app cannot be reused as a general Node runtime that inherits its
permissions. Sullam still needs `RunAsNode` because it starts its server and helpers with its own
binary; the steps to remove that need are in `docs/DESKTOP.md`. Until then, the app strips
`NODE_OPTIONS` from the server's environment.

**Decision for Sullam:** Ship the desktop app as a second way to run the same Sullam. On its own
computer it offers "Continue with ChatGPT" and the providers' own signed-in tools; pointed at an
organisation's server it is only a native window, and the server's rules apply. The shared server
keeps the admin-managed registry from section 1 and offers no subscription login. Before a public
release: Developer ID signing and notarisation, the fuse changes above, and an OpenAI client id.

## 11. Memory, self-improving agents and ontology (Nov 2026)

**Anthropic "dreaming".** Added to Claude Managed Agents on 6 May 2026 as a research preview
([announcement](https://claude.com/blog/new-in-claude-managed-agents)). A dream reads one memory
store and up to 100 past sessions, then writes a *new* store: it merges duplicates, replaces stale
or contradicted entries and surfaces new insights. The input store is left unchanged, results can
be applied automatically or held for review, and memory versions are kept
([docs](https://platform.claude.com/docs/en/managed-agents/dreams)). It changes memory, not model
weights. A security caveat from a secondary source: a prompt-injected session could plant "facts"
that a later dream promotes, so reviewed memory should be attached read-only where possible.

**Anthropic, "Components of agent memory"** ([research](https://www.anthropic.com/research/components-of-agent-memory)).
Memory works in layers: raw transcripts, agent notes, a curated wiki, and a small context injected
into each request. Fewer, verified memories beat many; secondary write-ups report an agent with 9
memory files outperforming one with 413, and fixed save rules ("record failures only") losing much
of the gain. **Sleep-time compute** (Letta; [arXiv 2504.13171](https://arxiv.org/abs/2504.13171))
is the same idea from research: use idle time to reorganise context so answers are cheaper later.

**Self-improving agents compared.**

| Project | What it learns | How it is controlled |
|---|---|---|
| [Hermes Agent](https://hermes-agent.nousresearch.com/docs/user-guide/features/skills) (Nous Research) | Writes a skill after complex tasks, recovered errors or corrections | Optional `write_approval`; a 7-day [Curator](https://hermes-agent.nousresearch.com/docs/user-guide/features/curator) merges and archives (never deletes) and writes a report |
| [OpenClaw](https://docs.openclaw.ai/concepts/dreaming) | Opt-in dreaming with a `DREAMS.md` diary | Promotion threshold; a Dreams tab. Its public skill marketplace reportedly grew to 800+ malicious skills (secondary source) |
| [DeerFlow 2](https://github.com/bytedance/deer-flow) (ByteDance, about 85k stars, MIT) | `memory.json` facts with confidence, count and token limits; SKILL.md skills | Lead agent plus sub-agents, a sandbox per thread, outbound-only channels |
| [Pi](https://github.com/earendil-works/pi) (Pi 1.0, 1 Oct 2026) | A minimal coding-agent loop; the engine inside OpenClaw | Desktop apps for it are community projects |
| Letta, Agent Zero, OpenHands, goose | Memory blocks, consolidation, skills | Letta keeps memory as git-backed files, so changes are diffable |

The common thread is the [Agent Skills](https://agentskills.io) folder format and approval before
anything learnt goes live.

**Ontology.** Palantir's model has object, link and action types; actions are the only way to
change data, and each one can be exposed to agents as a tool
([Ontology MCP](https://www.palantir.com/docs/foundry/developer-console/ontology-mcp)). Research
compiles an ontology into the agent's tools so its rules are enforced when the agent writes, not
just suggested in a prompt ([arXiv 2602.03439](https://arxiv.org/abs/2602.03439)). Graphiti keeps
facts bi-temporal (when true in the world, when recorded), so superseded facts are closed, not
deleted ([docs](https://help.getzep.com/graphiti/getting-started/overview)). SKOS gives each
concept one preferred label per language plus synonyms, which suits Arabic and English
([W3C](https://www.w3.org/TR/skos-reference/)). For retrieval, LightRAG updates its graph
incrementally and is the cheaper default; GraphRAG's whole-corpus summaries cost more to index.

**Decision for Sullam:**
- Sullam already learns through **lessons**: tested on past cases, approved by two people,
  canaried, versioned. The next step is a nightly **memory review** in the same shape: Sullam
  proposes merges, corrections and removals with the conversations they come from, an
  administrator approves them, and every memory version is kept. Live memory stays read-only to
  the agent.
- Keep memory small and budgeted, and let the model judge what is worth keeping.
- Skills Sullam drafts by itself wait for approval, and skills come only from the organisation's
  own registry, never a public marketplace.
- Records already work like an ontology (types, fields, links and actions with permissions).
  Facts extracted from documents should arrive as *proposed* links with their source until a
  person confirms them.
- Show self-improvement with numbers: each lesson or memory change is scored on replayed cases
  before and after, as the lesson test already does.

## 12. Voice and recent open-source releases (Nov 2026)

**Speech-to-text for Arabic and English.** On the open Arabic leaderboard
([leaderboard](https://github.com/Natural-Language-Processing-Elm/open_universal_arabic_asr_leaderboard),
July 2026), Cohere Transcribe Arabic 07-2026 (Apache 2.0, about 2B parameters) leads with about
25.9% average word error rate, ahead of Meta OmniASR-7B and Qwen3-ASR
([model](https://huggingface.co/CohereLabs/cohere-transcribe-arabic-07-2026)). For live talk,
Voxtral-Mini-4B-Realtime has an Arabic variant and is served by vLLM
([model](https://huggingface.co/mistralai/Voxtral-Mini-4B-Realtime-Arabic)); NVIDIA's Nemotron 3.5
ASR Streaming (0.6B) is far cheaper per stream
([model](https://huggingface.co/nvidia/nemotron-3.5-asr-streaming-0.6b)). whisper-large-v3-turbo
remains the CPU and Mac fallback, which is what Sullam uses today.

**Text-to-speech with Arabic and a commercial licence:** NVIDIA Magpie TTS Multilingual
([model](https://huggingface.co/nvidia/magpie_tts_multilingual_357m)), SILMA TTS, which adds
diacritics itself ([model](https://huggingface.co/silma-ai/silma-tts)), and Chatterbox
Multilingual (MIT, watermarked). No commercially licensed Gulf-dialect voice was found, so spoken
answers would be in Modern Standard Arabic.

**Turn-taking:** Silero VAD in the app and Smart Turn v3 on the server
([Smart Turn](https://github.com/pipecat-ai/smart-turn)), both small enough for a CPU.

**ORILO** ([orilo.live](https://orilo.live/)) is a consumer voice agent for phones, not open
source. The lesson is its shape: a fast voice that talks while a slower agent works in the
background, with important actions confirmed on screen.

**Releases worth using or watching.**
- **Google EmbeddingGemma 2** (6 Oct 2026, Apache 2.0, 740M parameters): text, images, video and
  audio in one 768-dimension space, in about 567 MB of memory
  ([blog](https://blog.google/innovation-and-ai/technology/developers-tools/embeddinggemma-2/)).
  This is the small Google model for searching images by text. Qwen3-VL-Embedding and its
  reranker are the higher-accuracy tier ([repo](https://github.com/QwenLM/Qwen3-VL-Embedding)).
- **Anthropic:** FlashProve (3 Nov 2026) proves which model produced an answer
  ([research](https://www.anthropic.com/research/provable-inference)); worth watching, not needed
  yet. Also the sandbox runtime (Apache 2.0) for confining agent tools, the Petri and Bloom
  evaluation tools, the Agent Skills standard, and MCP, now run by the Linux Foundation
  ([2026-07-28 spec](https://blog.modelcontextprotocol.io/posts/2026-07-28/)).
- **OpenAI:** gpt-oss (Apache 2.0) and gpt-oss-safeguard, which applies a policy the client writes
  in its own words ([report](https://openai.com/index/gpt-oss-safeguard-technical-report/)).
- **NVIDIA:** Nemotron 3.5 Content Safety, a guardrail model that covers Arabic
  ([catalogue](https://catalog.ngc.nvidia.com/orgs/nim/teams/nvidia/models/nemotron-3.5-content-safety)),
  and the OpenMDW licence for its models.
- **Models a client can run themselves:** Gemma 4, DeepSeek V4-Flash (MIT), and the Arabic-first
  Jais 2 and Fanar-2-27B (Apache 2.0).

**Decision for Sullam:**
- **Voice:** push-to-talk first. The microphone button already records a voice note and the
  server transcribes it; the next step is a talk mode that streams speech to text, runs the same
  agent and approvals, and speaks the answer back. Speech engines sit behind OpenAI-style
  endpoints so a client can swap them. Test any engine on 1 to 2 hours of the client's own
  Gulf-accented, mixed Arabic and English audio before choosing.
- **Search:** offer EmbeddingGemma 2 as the default on-server embedder for documents and images.
- **Safety:** add Nemotron 3.5 Content Safety or gpt-oss-safeguard as an optional check alongside
  the existing data-class rules.

## 13. Department workflows and sign-offs

**What leading tools do.** Workflow builders for business users (Power Automate, Workday,
Kissflow, ServiceNow, n8n, Pega) converge on the same pieces: a vertical list of steps with "+"
between them; approvals by any one person, everyone, or one after another; reminders at 50% and
75% of a deadline and escalation at 100%; "approved by X on behalf of Y" when someone steps in; and
running cases staying on the version they started with. ServiceNow's defaults of 50%, 75% and 100%
are typical (reported by a third party: [Infracue](https://infracue.com/blog/servicenow-sla-breach)).
n8n's licence rules out embedding it in a product, and Camunda 8 is costly to self-host
([n8n licence](https://docs.n8n.io/n8n-community-license/community-license/license-faq)).

**Engines.** DBOS is a library on Postgres with waits and timeouts, so every run can be inspected
with SQL ([DBOS](https://docs.dbos.dev/ai/hitl)). Temporal is the proven option at scale, with
durable timers and signals ([Temporal](https://docs.temporal.io/develop/typescript/workflows/timers)).

**Decision for Sullam:** The prototype's own engine runs versioned workflow definitions with a
sign-off step: one approver, everyone, or one after another, with a deadline, an escalation
contact and the facts the approver should see. A late sign-off escalates once and **is never
approved by the clock**, and skipping a wait cannot pass it. Any step can run "only when" a
condition holds. A department can also describe a workflow in a sentence, in English or Arabic,
and edit the draft. For production, the same definitions can run on DBOS or Temporal.

## 14. A natural voice for free, measured on this Mac (21 Nov 2026)

The owner asked for free voice options, on the Mac and online, and to choose the best at the end.
Before building, every open-source piece was measured on the owner's MacBook Pro (M1 Pro, 16 GB,
macOS 15.5, CPU only). Scripts: `scripts/spike/voice/` (`fetch.sh` downloads the models into the
git-ignored `models/voice/`; `asr.mjs`, `tts.mjs`, `turn.mjs`, `loop.mjs`, `brain.mjs` measure; every
number below is in `out/results.jsonl`). Runtime: `sherpa-onnx-node` 2.0.2 (a prebuilt N-API addon,
35 MB, its own ONNX Runtime 1.28; it loads beside `onnxruntime-node` 1.21 in one process, in both
orders, with no `DYLD_LIBRARY_PATH`).

| Piece | Model | Measured | Verdict |
|---|---|---|---|
| Hearing | NVIDIA Nemotron 3.5 ASR streaming 0.6B, 560 ms chunks, int8 (OpenMDW-1.1, 453 MB) | 7× faster than real time (RTF 0.14, 2 threads); last words 75 ms after a flush; "Open the budget file", the Arabic sentence and the 32 s English/Arabic mix all right, with or without naming the language; first words on screen 0.7 s (English) to 1.3 s (Arabic) after speech starts; 1.5 s to load, 700 MB | Use |
| Someone speaking? | Silero VAD (MIT, 0.6 MB) | 0.09 ms per 32 ms window | Use |
| Finished speaking? | pipecat Smart Turn v3.2 (BSD-2, 8.7 MB) | 73 ms per check; 5 of 6 right on whole and cut sentences, English and Arabic. Only right when fed as trained: the last 8 s, zeros added **before** shorter audio, normalised, then Whisper features | Use |
| English voice | Kyutai Pocket TTS int8 (weights CC-BY-4.0) | First sound 150–180 ms (voice "loona"), RTF 0.18, streams within a sentence. **Fault:** with the "bria" reference voice the one-word text "Okay." ran on for 14 s, so a length cap and no one-word sentences are needed | Candidate |
| English and Arabic voice | Supertonic 3 int8 (31 languages, 10 voices; code MIT, model OpenRAIL-M: use restrictions that pass on to users) | 5 steps: first sound 310 ms for a short English sentence, RTF 0.14, 44.1 kHz; Arabic 700 ms for a whole sentence (the first clause is shorter). 8 steps: about 490 ms | Candidate |
| English voice | Kokoro v1.0 int8 (Apache-2.0) | RTF 0.7 on this Mac, 640–840 ms first sound, and words missing from its lexicon ("reminders", "dirhams") were skipped | Not used |
| Mac voices | `say` (Samantha, Majed) | 560–630 ms for a whole sentence | Fallback |
| The whole loop | Silero + Nemotron + Smart Turn + a scripted answer + voice | **Last word to first sound 0.70 s (Pocket) / 0.75 s (Supertonic)**; Arabic 1.1 s; about 1.0–1.3 GB with everything loaded | Pass (bar 0.9 s) |
| The brain | The owner's Claude sign-in through the `claude` command-line tool | A new process per answer: first word 1.7 s (Haiku 5.5), 2.3 s (Sonnet 5.5). **One process kept open for the call: 0.64 s (Haiku)** | Keep one open |

- **Expected for a real call**: about 0.4 s to know the turn is over, about 0.7 s for the brain's first
  clause, 0.15–0.3 s to the first sound: roughly **1.3–1.4 s** from the last word, against 0.5–0.9 s
  quoted for Gemini Live.
- **Echo**: Sullam's own voice played back at −20 dB was taken for speech by the VAD and recognised word
  for word. Interrupting therefore cannot rest on "someone is speaking": it needs words that are not
  the ones Sullam is saying (the design's echo check), and a raised threshold while it speaks.
- **Not measured here**: listening quality, which the owner judges from `out/listen/*.wav`; Gemini Live
  (needs the owner's own key); the iPhone's echo cancelling.
- **Order of the speech wait**: Silero already holds 200 ms of quiet before it reports "no speech", so
  Smart Turn is asked at once (threshold 0.6), again 400 ms later (0.5) and at 800 ms (0.4); the turn
  ends at 1.4 s regardless. Asking only after a further 200 ms cost 0.2 s on every turn.

### In the app (22 Nov 2026)

Built as the "On this computer" engine (`server/voice/local/`): a helper process holds the models
(`voiceChild.ts`), the server runs the whole call (`session.ts`), and the page only streams its
microphone in tenths of a second over plain HTTP and plays what comes back over server-sent events
(no WebSocket server, so every request passes the same guards as the rest of the app, phone door
included). Measured in the browser at 375 px through the stand-in phone door, with a recording as the
microphone (`scripts/voice-local-check.mts` repeats the first four):

| Step | Measured |
|---|---|
| Models loaded (once; then kept ten minutes after the last call) | 2.6–3.5 s, about 1.0–1.1 GB |
| Turn over, after the last word | 0.17–0.25 s |
| First sound of a sentence (Pocket, "Loona") | 0.29–0.31 s |
| The talker's first words (one Claude Haiku 5.5 process kept open for the call) | 0.65 s; 1.4 s for the very first answer |
| **Last word to first sound, with the talker** | **1.26 s** |
| Last word to first sound, no talker (the agent answers; offline demo model) | 0.8 s |
| Cutting in: voice turned down / stopped, after the person starts speaking | 0.4–0.5 s / 1.1–1.3 s |
| Arabic (talker, then the Mac's own Arabic voice) | about 1.5 s from the words to the first sound |

- **Echo, in practice**: the first build compared what the microphone heard with everything Sullam had
  said in the last 30 s, so "Open the budget file" was taken for its own voice right after it had
  mentioned the budget file. It now compares only with the answer being played and what went to the
  voice in the last 8 s, and only while sound plays or just after.
- **What was heard is what is kept**: the talker writes a five-sentence answer in about a second, long
  before it has been said, so a spoken answer is written into the conversation only once its sound
  has finished or been cut, trimmed to what the page reports it played.

## 15. Agents that Sullam creates itself, and a memory that stays in order (22 Nov 2026)

The owner asked for agents the assistant can create itself, "similar to how Grok Bot or Muse works",
with a cap on how many, and for memory to be "managed very well". Three studies were done first: what
the two products really do, current practice for agent memory, and a map of Sullam's own code.

### What the products do

| | xAI Grok Bot | Meta Muse |
|---|---|---|
| Who creates a bot | You (a name and a picture; instructions are given in chat), and "your existing Bots can also suggest or create a focused Bot when a job should have a long-lived owner" | One agent per person; it "launches swarms of subagents" itself, not shown as a roster |
| A cap | None published; the real ceiling is the weekly usage pool, and every bot-to-bot message counts | None published; weekly tokens |
| Coordination | A primary bot "coordinates work with your other Bots"; "a single owner at each stage" | Side chats under one agent |
| Memory | Per bot, plus a few shared facts (name, time zone). Written without asking. **No memory screen**: you ask in chat | One shared `Memory.md` you can edit; "forget" is best effort |
| Removing one | Delete erases its memory, "including the shared facts it saved for your other Bots" | Reset wipes everything |
| Reported problems | Always-on bots burn usage; no spend cap; no off switch for bot-to-bot messages | An "Allow always" grant let it hand a buyer the owner's home address; stale memory after a correction |

Sources: docs.x.ai/grok-bot (bots, how-grok-bot-works, chat-and-collaboration,
approvals-security-and-privacy), x.ai/news/introducing-grok-bot, Meta help centre articles on Muse
(customising personality and memories, reminders and scheduled tasks, subscriptions),
muse.ai/blog/security-and-safety-for-ai-agents-our-approach-with-muse, cybernews.com on the
Marketplace incident. Comparable: ChatGPT scheduled tasks have a visible count cap per plan, and a
paused task frees a slot.

### What a well-kept memory does (established practice)

- **Layers**: a small part always in the prompt, a larger part fetched when relevant, transcripts as
  the ground truth (Letta's core/archival/recall; Anthropic, "Components of agent memory", Nov 2026).
- **Reconcile on write**: compare a new item with the nearest existing ones and add, update or do
  nothing (Mem0); a contradicting fact closes the old one and keeps it as history (Zep/Graphiti).
- **Two write paths**: at once only when the owner says "remember"; otherwise in the background.
- **One writer per shared store**: several agents writing one shared table kept 41 of 57 facts in
  Anthropic's test; one writer kept 57 of 57.
- **Scheduled consolidation** that merges, checks against the source, and can be undone.
- **Retrieval by relevance, recency and importance**, hybrid of meaning and keywords.
- **Provenance on every item, and owner control**: see, edit, delete, pause, a private conversation.
- **Poisoning is real**: web pages and documents have written false memories into ChatGPT and
  Gemini, including a delayed trigger that fires on the owner's next "yes" (Rehberger, 2024 and 2025);
  a 2026 study got poisoned memories written up to 99.8% of the time, and wrapping untrusted content
  in tags still let most through. Microsoft found companies planting "remember us" prompts.
- **LongMemEval**: commercial assistants lost 37 to 64% accuracy against reading the evidence, mostly
  by overwriting and by summaries that drop detail.

### Where Sullam is today

- Agents: `resident_agents`, a hard-coded cap of five, created only by the owner; no tool lets the
  assistant list, create or hand work to one; threads carry no agent.
- Memory: one owner-wide `memories` table (200 notes), always-included block chosen by word overlap,
  no embeddings, a nightly review ("dream") that proposes merges with quotes and can be undone, and a
  per-agent journal. `remember` writes without asking **even after a web page or a file has been
  read**, though `set_reminder` already asks in that case.

### The design

**Agents**
- The cap becomes a setting: 8 by default, 2 to 12, changed on the Mac. Only live agents count;
  a paused or archived one frees its slot.
- Each agent has one job, written as a single line (its purpose), and records who made it.
- Sullam (the first agent) coordinates: it sees the roster (name, job, state) in its prompt, so it
  hands a request to the agent that owns it instead of doing the same work twice.
- New tools: `list_agents`; `propose_agent` (a card: name, job, what it will do and when; one tap
  creates it); `hand_to_agent` (work goes to that agent and its report comes back to the conversation);
  changing or archiving an agent also goes through a card.
- By default Sullam asks before it creates an agent. A switch on the Mac, "Create agents without
  asking", lets it create within the cap and tells you with an Undo. It always asks when the
  conversation holds outside content (a web page, a file, a connector's answer).
- An agent made by the assistant never gets more tools than the conversation that made it, and
  inherits no "always allow".
- Pausing stops an agent's schedules and keeps its memory. Archiving moves its goals to Sullam and
  keeps its notes readable; nothing shared is lost when an agent goes.

**Memory**
- Two scopes: **about you** (shared by every agent) and **each agent's own notes** (what it learned
  doing its job). Sullam and your own conversations write the shared part; other agents propose, and
  the proposal waits under "To review" until you or the nightly review accept it.
- Writing reconciles: the same thing said again refreshes the old note; a changed fact replaces it and
  keeps the old one as history, with Undo.
- Reading: your "About you" text and the agent's own block come first, then the most relevant notes
  by meaning (the multilingual model already on the Mac), keywords, recency and use.
- Limits: 400 shared notes and 150 per agent. Near a limit the review merges and puts away what has
  not been used for 90 days; it never deletes on its own.
- The nightly review also covers agents' notes and journals, and writes a list of what changed.
- Safety: once outside content is in a conversation, `remember` no longer writes silently: the note
  waits for you. Secrets are refused as before. A deleted note leaves a fingerprint so the review
  cannot learn it again from old conversations.
- A new agent starts with the shared part, the brief its creator wrote, and an empty notebook.
- The Memory page shows both scopes, who wrote each note and where it came from, "To review" and
  "Recently learned".

**Checked by**: `memory-check.mts` (one agent's note never reaches another's prompt; a changed fact
supersedes; restating does not grow the store; a web page's "remember this" becomes a waiting note,
not a memory; a deleted note stays gone after a review) and `resident-check.mts` (the cap as a
setting, creation by card, hand-over, pause and archive).

### Built so far (22 Nov 2026)

Agents: the cap as a setting, the one-line job, pause, who made it, and the four tools (`list_agents`,
`create_agent` with an optional schedule, `hand_to_agent`, `change_agent`) in
`server/resident/agent-tools.ts`; a per-call approval hook (`ToolDef.asks`) so making an agent asks
unless the person chose otherwise, and always after outside content; hand-over reports back to the
conversation it came from; no chains. Memory: the two scopes, reconcile on write, supersede with undo,
waiting notes with accept and decline, forgotten marks, the outside-content gate for `remember` and
`forget_memory`, both scopes on the Memory page. With the owner's Claude plan in a scratch workspace
the assistant looked at the roster, proposed an agent with a job and instructions that already
followed what memory says about the owner, and after one tap reported it; asked to remember one thing
about the owner and one about its own work, it put each in the right part.

Not built yet: retrieval by meaning (notes are still chosen by keywords, with Arabic folding); the
nightly review covering agents' notes and journals and putting away what has not been used for 90
days (use is now counted, nothing acts on it); a conversation of its own for each agent and the
agent-first home on the phone; an off-the-record conversation.

## 16. Speed on the phone, and what the others do (24 Nov 2026)

The owner asked for the phone version to reach the level of Perplexity's new assistant, Grok Bot and
Muse: faster, searching correctly, efficient.

**What they ship on the phone.** Perplexity "teammates" (4 Nov, on iPhone and Android 18 Nov): a call
button gives one a project by voice, it works while the app is closed, "when it needs a decision, it
sends a notification" ([Perplexity](https://www.perplexity.ai/hub/blog/work-with-teammates-on-mobile-with-voice-mode)).
Its quick answers are fast because a small model takes the quick path and retrieval is ready before
the model writes (secondary write-ups only). Grok Bot on iPhone: a chat per bot; notifications for a
result, a question or an approval; share sheet, Shortcuts and the Action Button; a weekly usage limit
([xAI docs](https://docs.x.ai/grok-bot/mobile.md)). Muse: reviews fault its searching (3 of 7
shopping tasks worked, Tom's Guide).

**Where Sullam lost time.** Every step of an answer started a new `claude -p` process with the whole
conversation; a web search was three or four such steps, the search itself a second process on the
full-size model.

**Measured on this Mac** (Claude Code 2.1.316, 24 Nov):

| | First words |
|---|---|
| New process per answer (Haiku, Sonnet; short prompt) | 1.1 to 2.5 s |
| Process started ahead, first message | 0.58 to 0.73 s |
| Same process, second message | 0.55 to 0.60 s |

The tool reads `--system-prompt-file` once, at start (a file changed after start was not read), so a
process started ahead carries a short fixed system prompt and the conversation's instructions travel in
its first message, inside `<app-instructions>`.

In the app (`scripts/measure-speed.mts`, six everyday questions, medians):

| | First words | Whole answer |
|---|---|---|
| Before (a new process each time, Sonnet, its default effort) | 1.36 s | 2.85 s |
| Now, Thinking (processes started ahead and kept, Sonnet) | 0.84 s | 1.63 s |
| Now, Quick (Haiku, lowest effort) | 0.81 s | 1.08 s |

One of the six ("is a tomato a fruit…") took 21 s on Sonnet both ways: it chose to search the web.
That path is the next stage.

**Checked by**: `speed-check.mts` (45 checks with a stand-in Claude tool: the same process for the
next step with only the result; a changed conversation, changed instructions, Stop, a made-up result
and idle each start fresh; warm-up; the small model for titles; timing marks; the live line taking
new topics).

### Search (24 Nov 2026)

**Where a looked-up answer spent its time** on a Claude plan alone (`scripts/eval/search-eval.mts`,
twelve questions with known answers, Sonnet): every question searched, all twelve right and cited,
median 17.5 s. One search through the plan's own tool takes about 16.5 s on Sonnet and 10 to 11 s on
Haiku (measured with `cliPlanAdapter.search` directly); reading the best three pages side by side takes
another 2.5 s. Anthropic's search behind the tool is most of it, so the plan alone cannot be made fast.

**What changed**: engines fastest first (a search key, then an API model's own search, then a plan's
tool); a plan's search on its small model at the lightest effort with `--max-turns 4` and a 45 s limit;
the best three pages read in the same step after a fast search; the same search within ten minutes and
the same page within the hour answered from memory; a question about now searched before the model
starts when a fast search is set up, or always with "Search the web"; a recency the model can ask for;
the person's city in the instructions.

**After**, the same twelve questions on the Claude plan alone: 12/12 right and cited, median 14.3 s
(from 17.5 s). Reading pages in the same step is kept for fast engines only: after a plan's search it
added 2.5 s and the plan's extracts were already enough. With a search key a search takes about a
second; that path is checked with stand-in engines (`web-check.mts`), not yet on the real web.

**Free search allowances, checked 24 Nov 2026** (each from the provider's own page or documentation):
Tavily, 1,000 searches a month free with no card
([docs](https://docs.tavily.com/documentation/api-credits)); Brave Search API, a $5 credit each month
(about 1,000 searches) on a metered account
([plans](https://api-dashboard.search.brave.com/app/plans)); Gemini API, 5,000 grounded requests a
month on the Gemini 3 models, then $14 per 1,000
([pricing](https://ai.google.dev/pricing)).


## 17. Should Sullam's engine move onto a mature agent? (25 Nov 2026)

The owner asked whether Sullam's core should be replaced by, or rebuilt on, a mature open-source
agent: OpenManus by name, opencode, Hermes Agent and others. Each was checked on its own pages and
GitHub on 25 Nov 2026. The plan that came out of it is `docs/CORE_ROADMAP.md`.

**General agents in the Manus style.**
- **OpenManus** (MIT, Python, 59k stars): a quick prototype from March 2025. Releases v0.1 to v0.3
  all on 10 Apr 2025, last change on `main` 16 Aug 2026 ([repo](https://github.com/FoundationAgents/OpenManus)).
  A tool-calling loop that ends on a `terminate` tool or 20 steps; memory is the last 100 messages
  with no summary and nothing kept; "multi-agent" is one agent after another; Docker or Daytona for
  a sandbox; browser through the browser-use MCP server. Users report loops and runaway token use.
  Weaker than Sullam's engine on every point that matters here.
- **OpenHands**: the main repo is now "Agent Canvas" (TypeScript, Node 24, Electron); the agent is the
  Python `software-agent-sdk`, released several times a week, with a TypeScript client over HTTP
  ([repo](https://github.com/OpenHands/OpenHands), [SDK paper](https://arxiv.org/html/2511.03690v2)).
  Worth taking: an append-only event log from which the model's view is derived; summarising the
  middle when full and recording that as an event; approvals as "analyser + policy".
- **DeerFlow 2** (ByteDance, MIT, Python on LangGraph): the most active of these. Its goal check
  returns a typed reason when a goal is not met and caps hidden continuations
  ([context guide](https://github.com/bytedance/deer-flow/blob/main/docs/guide/context.md)).
- **Suna**, now Kortix CompanyOS: Elastic License 2.0, which forbids offering it as a service. Out.
- **Manus** itself ([context engineering](https://manus.im/blog/Context-Engineering-for-AI-Agents-Lessons-from-Building-Manus),
  [Wide Research](https://manus.im/docs/features/wide-research.md)): keep the prompt's start fixed for
  the cache, mask tools instead of removing them, keep a plan the agent rewrites, leave failures in
  view, and for wide work let many helpers with fresh contexts work at once.

**Agents and toolkits Sullam could have been built on.**
- **opencode v2** (MIT, TypeScript, Bun first; [repo](https://github.com/anomalyco/opencode)): a very
  active coding agent with an HTTP server, plugins, ordered allow/ask/deny permission rules and
  `opencode acp`. One person, one folder; no scheduling, long-term memory or ladder; the whole API was
  rewritten at 2.0. Fit: an outside agent for coding, not the core.
- **Hermes Agent** (MIT, Python; [docs](https://hermes-agent.nousresearch.com/docs/developer-guide/architecture)):
  a personal agent that writes its own skills (held for approval), keeps a small memory fixed for the
  length of a session, compresses with a fixed outline (goal, constraints, progress, decisions, next
  steps), and speaks ACP. Fit: an outside agent, and the model for "skills it proposes".
- **pi** (MIT, TypeScript; now earendil-works/pi) and **OpenClaw** (MIT, TypeScript, Node 24): OpenClaw
  began on pi and now owns its engine ("no external agent framework packages remain",
  [docs](https://docs.openclaw.ai/agent-runtime-architecture)). Its loop takes messages sent while it
  works (steer, follow up), saves notes before summarising, and lets one writer at a time touch a
  conversation.
- **Claude Agent SDK**: Claude only, not open source, and "Anthropic does not allow third party
  developers to offer claude.ai login" unless approved ([overview](https://code.claude.com/docs/en/agent-sdk/overview)).
- **Vercel AI SDK** (Apache-2.0; v7 since June 2026) and **pi-ai** (MIT): libraries for model
  vendors. pi-ai pins four vendor SDKs and the AWS tree; the AI SDK changed major version three times
  in a year. A short trial against Sullam's own adapters decides (roadmap stage 1A).
- **Official MCP TypeScript client** v2 (`@modelcontextprotocol/client`, Apache-2.0): used by opencode
  and OpenClaw; brings sign-in for remote connectors and the 2026-07-28 spec. Adopted.
- **models.dev** (MIT): an open list of models with their sizes and prices. Adopted as a bundled
  snapshot.
- **Agent Skills** (SKILL.md, given to the Agentic AI Foundation; used by more than 70 products):
  adopted as the skill format.

**Decision.** Keep Sullam's engine; borrow the ideas above; use the MCP client and the models.dev
snapshot; offer opencode, Codex, Goose, Hermes, Gemini and Claude Code as outside agents over ACP.
The reasons: the governance that sets Sullam apart (the ladder, approvals, the ledger, data classes,
resume, bilingual steps) lives in the engine and none of the candidates has it; each would add a
second runtime with its own storage; and the most-starred project built like Sullam (OpenClaw) went
the same way.

**The library trial (roadmap stage 1A, 25 Nov 2026).** `@ai-sdk/anthropic` 4.0.108 (Apache-2.0) behind
Sullam's provider contract, run through the same cases as Sullam's own adapter
(`scripts/provider-check.mts`, with `SULLAM_PROVIDER_TRIAL`):

| | Bar | Library | Sullam's adapter |
|---|---|---|---|
| The twelve cases | 11 of 12 | 12 of 12 | 9 of 12 (thinking, redacted thinking and failed-tool marks missing) |
| A stream that breaks off part-way | an error, tried again | taken as a finished answer | an error, tried again |
| Glue around it | at most 120 lines | 89 lines, plus Sullam's idle timer, error sentences and egress check still needed | none |
| New packages | at most 6 | 8 (zod 8 MB, `@workflow/serde`, `json-schema` under AFL/BSD) | none |
| Size | at most 5 MB | 15 MB installed | none |
| Import time | under 100 ms | about 40 ms | none |
| Plan sign-in shipped | none | none | none |

It fails the bar on packages and size, and its handling of a broken-off stream would turn a dropped
connection into a short answer marked done. The version number (108 patch releases of major 4)
matches the churn found earlier. Sullam keeps its own adapters. The trial did show what the three
missing cases need: thinking blocks arrive with a `signature_delta` and go back first in the
assistant turn, redacted blocks go back as they came, and a failed tool result carries `is_error`.
Those are built in stages 1B and 2D.

**Claude's thinking and Claude on the clouds (roadmap stage 2D, re-checked 26 Nov 2026).**
- The Claude 5 family thinks when the request says nothing about thinking; Opus 4.8, 4.7, 4.6 and
  Sonnet 4.6 think only when it sets `thinking: {type: "adaptive"}`, so Sullam sets it for them (and sends
  no `temperature` with it), and Opus 4.5 and older are sent no thinking field (re-checked 11 Dec 2026).
  Effort on those: Opus 4.7 and 4.8 `low` to `max` with `xhigh`, Opus 4.6 and Sonnet 4.6 `low`, `medium`,
  `high`, `max`, Opus 4.5 `low` to `high`. Within a tool-use turn "you must pass the thinking blocks
  from the assistant message back to the API, complete and unmodified"
  ([Thinking](https://platform.claude.com/docs/en/build-with-claude/thinking)). Sullam did not, so Claude
  quietly stopped thinking after its first tool call. Each tool-calling turn is now kept as it came
  (thinking with its signature, redacted thinking, text, tool_use) and sent back unchanged within the job.
- Fable 5.x, Mythos 5.x, Opus 5.5, Sonnet 5.5 and Haiku 5.5 run a prefix check on thinking sent back: a
  change to `system`, `tools` or an earlier message after the block was written invalidates it, with a 400
  on Fable 5.2 and Mythos 5.x ([Prefix checks](https://platform.claude.com/docs/en/build-with-claude/preserved-thinking/prefix-checks)).
  `cache_control` and `tool_choice` do not count. So for these conversations Sullam does not shorten earlier
  results and keeps the tools on the last turn (with `tool_choice: none`). The documented recovery for a
  400 "bound to a different conversation" is `thinking.block_binding.prefix_mismatch_behavior: "drop_block"`
  with the beta header `thinking-binding-controls-2026-08-01`, on that conversation's later requests: Sullam
  does exactly that, and does not send it otherwise.
- Claude in Amazon Bedrock serves the Messages API at `https://bedrock-mantle.{region}.api.aws/anthropic/v1/messages`,
  with model ids such as `anthropic.claude-sonnet-5-5` and a Bedrock API key in `x-api-key` or as a bearer
  token. `me-central-1` (UAE) is listed with the Global endpoint type only. Fable 5.2 and Mythos 5.2 are on
  `bedrock-runtime` only ([Claude in Amazon Bedrock](https://platform.claude.com/docs/en/build-with-claude/claude-in-amazon-bedrock)).
  This replaces the `/anthropic` path on `bedrock-runtime` and the `global.` ids noted in §2.
- Claude on Google Cloud (Google managed): `…/v1/projects/{project}/locations/{global|us|eu|region}/publishers/anthropic/models/{model}:streamRawPredict`,
  no `model` in the body, `anthropic_version: "vertex-2023-10-16"`, a Google sign-in token. Regional
  endpoints serve Sonnet 4.6 and earlier only ([Google managed](https://platform.claude.com/docs/en/build-with-claude/claude-models-on-google-cloud/google-managed)).
