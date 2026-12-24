/**
 * The model adapter. One interface, one implementation (Gemini via the REST API),
 * so swapping to Groq or an OpenAI-compatible endpoint is a change in this file only.
 *
 * We stream: the browser sees words as they arrive, and every tool call is a
 * separate event, which is what makes the tool trace visible in the UI.
 */
import { config } from '../config.ts';

export interface ToolDeclaration {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}

export interface FunctionCall {
  name: string;
  args: Record<string, unknown>;
}

export type ModelPart =
  | { text: string }
  | { functionCall: FunctionCall }
  | { functionResponse: { name: string; response: Record<string, unknown> } };

export interface ModelTurn {
  role: 'user' | 'model';
  parts: ModelPart[];
}

export interface StreamEvent {
  type: 'text' | 'function_call' | 'usage';
  text?: string;
  call?: FunctionCall;
  usage?: Usage;
}

export interface Usage {
  prompt_tokens: number;
  completion_tokens: number;
  total_tokens: number;
}

export interface Model {
  stream(history: ModelTurn[], tools: ToolDeclaration[], system?: string): AsyncGenerator<StreamEvent>;
}

const ENDPOINT = 'https://generativelanguage.googleapis.com/v1beta/models';

export class GeminiModel implements Model {
  #apiKey: string;
  #model: string;

  constructor(apiKey = config.geminiApiKey, model = config.geminiModel) {
    this.#apiKey = apiKey;
    this.#model = model;
  }

  async *stream(history: ModelTurn[], tools: ToolDeclaration[], system?: string): AsyncGenerator<StreamEvent> {
    if (!this.#apiKey) throw new Error('GEMINI_API_KEY is not set');

    const body = {
      ...(system ? { systemInstruction: { parts: [{ text: system }] } } : {}),
      contents: history.map((turn) => ({
        role: turn.role,
        parts: turn.parts.map((part) => {
          if ('text' in part) return { text: part.text };
          if ('functionCall' in part) return { functionCall: part.functionCall };
          return { functionResponse: part.functionResponse };
        }),
      })),
      tools: [{ functionDeclarations: tools }],
      generationConfig: { temperature: 0.3, maxOutputTokens: 1024 },
    };

    const response = await fetch(
      `${ENDPOINT}/${this.#model}:streamGenerateContent?alt=sse&key=${encodeURIComponent(this.#apiKey)}`,
      { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) },
    );

    if (!response.ok || !response.body) {
      const detail = await response.text().catch(() => '');
      throw new Error(`Gemini ${response.status}: ${detail.slice(0, 300)}`);
    }

    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';

    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split('\n');
      buffer = lines.pop() ?? '';

      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed.startsWith('data:')) continue;
        const payload = trimmed.slice(5).trim();
        if (!payload || payload === '[DONE]') continue;
        let parsed: {
          candidates?: { content?: { parts?: ModelPart[] } }[];
          usageMetadata?: { promptTokenCount?: number; candidatesTokenCount?: number; totalTokenCount?: number };
        };
        try {
          parsed = JSON.parse(payload);
        } catch {
          continue;
        }

        for (const part of parsed.candidates?.[0]?.content?.parts ?? []) {
          if ('text' in part && part.text) yield { type: 'text', text: part.text };
          if ('functionCall' in part && part.functionCall) {
            yield { type: 'function_call', call: part.functionCall };
          }
        }

        if (parsed.usageMetadata) {
          yield {
            type: 'usage',
            usage: {
              prompt_tokens: parsed.usageMetadata.promptTokenCount ?? 0,
              completion_tokens: parsed.usageMetadata.candidatesTokenCount ?? 0,
              total_tokens: parsed.usageMetadata.totalTokenCount ?? 0,
            },
          };
        }
      }
    }
  }
}

export function createModel(): Model {
  return new GeminiModel();
}

/** Published Gemini 2.5 Flash pricing, USD per million tokens. Used by the eval report. */
export const PRICING = { input_per_million: 0.3, output_per_million: 2.5 };

export function estimateCost(usage: Usage): number {
  return (usage.prompt_tokens / 1_000_000) * PRICING.input_per_million +
    (usage.completion_tokens / 1_000_000) * PRICING.output_per_million;
}
