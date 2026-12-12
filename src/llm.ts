import { z } from "zod";
import "./config.js";

// One small model call per skill, through any OpenAI-compatible chat API (OpenRouter by default).
// Free models rarely support strict structured output, so we ask for a JSON object, give the
// fill-in template (built from the schema) in the prompt, validate with Zod, and retry (up to 3 tries) with the errors if it doesn't fit.

const BASE_URL = (process.env.LLM_BASE_URL ?? "https://openrouter.ai/api/v1").replace(/\/$/, "");
const API_KEY = process.env.OPENROUTER_API_KEY || process.env.LLM_API_KEY || "";
/** First is the primary; the rest are OpenRouter fallbacks if it is down or rate-limited. */
export const MODELS = (
  process.env.LLM_MODEL ?? "google/gemma-4-31b-it:free,nvidia/nemotron-3.5-super-vl:free,openrouter/free"
)
  .split(",")
  .map((m) => m.trim())
  .filter(Boolean);
const IS_OPENROUTER = BASE_URL.includes("openrouter.ai");
const REASONING_HEADROOM = Number(process.env.LLM_TOKEN_HEADROOM ?? 4);

/** The model produced nothing usable (cut off, refused, invalid JSON twice): 502. */
export class SkillModelError extends Error {}
/** No API key configured: 503. */
export class ModelUnavailableError extends Error {}
/** The provider returned an HTTP error or timed out: 502. */
export class ModelRequestError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
  }
}

interface ChatMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

interface ChatResponse {
  model: string;
  choices: { message: { content: string | null }; finish_reason: string | null }[];
  usage?: { prompt_tokens: number; completion_tokens: number };
  error?: { message: string; code?: number };
}

async function chat(messages: ChatMessage[], maxTokens: number): Promise<ChatResponse> {
  if (!API_KEY) throw new ModelUnavailableError("No OPENROUTER_API_KEY configured");
  const body: Record<string, unknown> = {
    model: MODELS[0],
    messages,
    // Reasoning models count their thinking against max_tokens, so leave headroom and ask for little of it.
    max_tokens: maxTokens * REASONING_HEADROOM,
    temperature: 0.2,
    response_format: { type: "json_object" },
  };
  if (IS_OPENROUTER) body.reasoning = { effort: "low", exclude: true };
  if (IS_OPENROUTER && MODELS.length > 1) body.models = MODELS;

  const res = await fetch(`${BASE_URL}/chat/completions`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${API_KEY}`,
      "content-type": "application/json",
      "x-title": "Ziro skills-api",
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(90_000),
  }).catch((e: Error) => {
    throw new ModelRequestError(`Model request failed: ${e.name}`, 0);
  });

  const json = (await res.json().catch(() => ({}))) as ChatResponse;
  if (!res.ok || json.error) {
    throw new ModelRequestError(json.error?.message ?? `Model HTTP ${res.status}`, json.error?.code ?? res.status);
  }
  return json;
}

/** Pulls the JSON object out of a reply that may be wrapped in a code fence or prose. */
function extractJson(text: string): unknown {
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start === -1 || end <= start) throw new Error("no JSON object in reply");
  return JSON.parse(text.slice(start, end + 1));
}

type JsonSchema = {
  type?: string | string[];
  enum?: unknown[];
  description?: string;
  properties?: Record<string, JsonSchema>;
  items?: JsonSchema;
  anyOf?: JsonSchema[];
};

/** Turns a JSON Schema into a fill-in template; small models follow this far better than raw schema. */
function template(s: JsonSchema): unknown {
  if (s.anyOf) {
    const nonNull = s.anyOf.filter((x) => x.type !== "null");
    const inner = nonNull.length ? template(nonNull[0]) : null;
    return typeof inner === "string" ? `${inner} (or null)` : inner;
  }
  if (s.enum) return s.enum.join(" | ");
  const type = Array.isArray(s.type) ? s.type.find((t) => t !== "null") : s.type;
  if (type === "object" && s.properties) {
    return Object.fromEntries(Object.entries(s.properties).map(([k, v]) => [k, template(v)]));
  }
  if (type === "array") return s.items ? [template(s.items)] : [];
  if (type === "boolean") return true;
  if (type === "number" || type === "integer") return 0;
  return s.description ? `<${s.description}>` : "<text>";
}

const looksLikeSchema = (v: unknown) =>
  typeof v === "object" && v !== null && ("$schema" in v || ("properties" in v && "type" in v));

export async function generateJson<T>(opts: {
  schema: z.ZodType<T>;
  system: string;
  user: string;
  maxTokens: number;
}): Promise<{ data: T; model: string; usage: { input: number; output: number } }> {
  const shape = JSON.stringify(template(z.toJSONSchema(opts.schema) as JsonSchema), null, 2);
  const base: ChatMessage[] = [
    {
      role: "system",
      content: `${opts.system}\n\nReply with one JSON object only: no prose, no code fence. Fill in this template with your answer, keeping every key. Where a value lists options like "a | b", pick exactly one. Arrays may hold any number of items, including none. Replace each <...> with real content.\n${shape}`,
    },
    { role: "user", content: opts.user },
  ];
  let messages = base;
  const usage = { input: 0, output: 0 };

  const MAX_ATTEMPTS = 3;
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
    const res = await chat(messages, opts.maxTokens);
    usage.input += res.usage?.prompt_tokens ?? 0;
    usage.output += res.usage?.completion_tokens ?? 0;
    const choice = res.choices?.[0];
    const content = choice?.message?.content ?? "";
    let problem: string;
    try {
      const json = extractJson(content);
      if (looksLikeSchema(json)) throw new Error("You returned the template or schema itself. Return your actual answer with real values.");
      const parsed = opts.schema.safeParse(json);
      if (parsed.success) return { data: parsed.data, model: res.model, usage };
      problem = z.prettifyError(parsed.error);
    } catch (e) {
      problem = (e as Error).message;
    }
    console.warn(
      `llm: invalid reply (attempt ${attempt + 1}, ${res.model}, finish=${choice?.finish_reason}, ${content.length} chars): ${problem.slice(0, 600)}`,
    );
    if (process.env.LLM_DEBUG) console.warn(`llm: raw reply:\n${content.slice(0, 3000)}`);
    if (choice?.finish_reason === "length") throw new SkillModelError("Model output was cut off");
    // Show the model its latest mistake; an empty reply just gets a fresh try.
    messages = content.trim()
      ? [
          ...base,
          { role: "assistant", content: content.slice(0, 8000) },
          { role: "user", content: `That reply was not valid:\n${problem.slice(0, 1500)}\nReply again with the corrected JSON object only.` },
        ]
      : base;
  }
  throw new SkillModelError("Model returned no valid JSON");
}
