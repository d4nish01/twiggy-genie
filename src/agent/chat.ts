/**
 * Genie: the streaming agent behind POST /api/chat.
 *
 * Server-sent events, in order:
 *   session      the conversation id
 *   token        a chunk of assistant text
 *   tool_call    a tool the model is calling, with its arguments
 *   tool_result  what the tool returned (ok, summary, error code)
 *   cart         the cart after the turn, for the side panel
 *   done         conversation id, tool trace, token usage and cost
 *   error        a human-readable failure
 */
import type { IncomingMessage, ServerResponse } from 'node:http';
import { config } from '../config.ts';
import type { Database } from '../db/database.ts';
import type { User } from '../domain/types.ts';
import { HttpError, readJson } from '../http/http.ts';
import { buildCartView } from '../services/commerce.ts';
import {
  appendMessage,
  conversationBelongsTo,
  createConversation,
  loadHistory,
} from '../db/conversations.ts';
import { createModel, estimateCost, type FunctionCall, type ModelTurn, type Usage } from './llm.ts';
import { AGENT_TOOLS, runTool } from './tools.ts';
import { systemPrompt } from './prompts.ts';

const MAX_ROUNDS = 6;

export async function handleChat(req: IncomingMessage, res: ServerResponse, db: Database, user: User): Promise<void> {
  const body = await readJson<{ message?: string; conversation_id?: string }>(req);
  const message = (body.message ?? '').trim();
  if (!message) throw new HttpError(400, 'EMPTY_MESSAGE', 'Say something first.');
  if (!config.geminiApiKey) {
    throw new HttpError(
      503,
      'AGENT_NOT_CONFIGURED',
      'Genie needs an LLM key. Set GEMINI_API_KEY on the server; the MCP tools and the commerce API work without it.',
    );
  }

  res.writeHead(200, {
    'content-type': 'text/event-stream; charset=utf-8',
    'cache-control': 'no-cache, no-transform',
    connection: 'keep-alive',
    'x-accel-buffering': 'no',
  });

  const send = (event: string, data: unknown): void => {
    if (!res.writableEnded) res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  };

  let conversationId = body.conversation_id ?? '';
  try {
    if (!conversationId || !(await conversationBelongsTo(db, conversationId, user.id))) {
      conversationId = await createConversation(db, user.id);
    }
    send('session', { conversation_id: conversationId });
    await appendMessage(db, conversationId, { role: 'user', content: { text: message } });

    const stored = await loadHistory(db, conversationId, 20);
    const turns: ModelTurn[] = stored.map((entry) => {
      const content = entry.content as { text?: string; tools?: string[] };
      if (entry.role !== 'assistant') return { role: 'user', parts: [{ text: content.text ?? '' }] };
      // Tool results from earlier turns are replayed as text so the model keeps the
      // facts it needs (a confirmation id, an order id) without re-running tools.
      const notes = content.tools?.length ? `\n\n(tool results: ${content.tools.join('; ')})` : '';
      return { role: 'model', parts: [{ text: `${content.text ?? ''}${notes}` }] };
    });

    const model = createModel();
    let usage: Usage = { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 };
    const trace: { name: string; ok: boolean; code?: string }[] = [];
    const toolNotes: string[] = [];
    let assistantText = '';

    for (let round = 0; round < MAX_ROUNDS; round += 1) {
      const calls: FunctionCall[] = [];
      let roundText = '';

      for await (const event of model.stream(turns, AGENT_TOOLS, systemPrompt(user))) {
        if (event.type === 'text' && event.text) {
          roundText += event.text;
          send('token', { text: event.text });
        } else if (event.type === 'function_call' && event.call) {
          calls.push(event.call);
        } else if (event.type === 'usage' && event.usage) {
          usage = {
            prompt_tokens: usage.prompt_tokens + event.usage.prompt_tokens,
            completion_tokens: usage.completion_tokens + event.usage.completion_tokens,
            total_tokens: usage.total_tokens + event.usage.total_tokens,
          };
        }
      }

      if (roundText.trim()) {
        assistantText += (assistantText ? '\n' : '') + roundText.trim();
        turns.push({ role: 'model', parts: [{ text: roundText }] });
      }
      if (calls.length === 0) break;

      const responses: ModelTurn['parts'] = [];
      for (const call of calls) {
        send('tool_call', { name: call.name, args: call.args ?? {} });
        const run = await runTool(db, user, conversationId, call.name, (call.args ?? {}) as Record<string, unknown>);
        trace.push({ name: call.name, ok: run.ok, code: run.code });
        toolNotes.push(`${call.name} → ${run.summary}`);
        send('tool_result', { name: call.name, ok: run.ok, summary: run.summary, code: run.code });
        responses.push({
          functionResponse: {
            name: call.name,
            response: { ok: run.ok, summary: run.summary, data: run.data as Record<string, unknown> },
          },
        });
      }
      turns.push({ role: 'user', parts: responses });
    }

    await appendMessage(db, conversationId, {
      role: 'assistant',
      content: { text: assistantText, trace, tools: toolNotes },
    });

    const cart = await buildCartView(db, user);
    send('cart', cart);
    send('done', {
      conversation_id: conversationId,
      trace,
      usage,
      cost_usd: Number(estimateCost(usage).toFixed(6)),
    });
  } catch (error) {
    send('error', { message: error instanceof Error ? error.message : 'Genie failed.' });
  } finally {
    res.end();
  }
}
