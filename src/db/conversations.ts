import type { Database } from './database.ts';

export interface StoredMessage {
  role: 'user' | 'assistant' | 'tool';
  content: unknown;
}

export async function createConversation(db: Database, userId: string): Promise<string> {
  const { rows } = await db.query<{ id: string }>(`insert into conversations (user_id) values ($1) returning id`, [userId]);
  return rows[0].id;
}

export async function conversationBelongsTo(db: Database, conversationId: string, userId: string): Promise<boolean> {
  const { rows } = await db.query<{ id: string }>(
    `select id from conversations where id = $1 and user_id = $2`,
    [conversationId, userId],
  );
  return rows.length > 0;
}

export async function appendMessage(db: Database, conversationId: string, message: StoredMessage): Promise<void> {
  await db.query(`insert into messages (conversation_id, role, content) values ($1,$2,$3::jsonb)`, [
    conversationId,
    message.role,
    JSON.stringify(message.content),
  ]);
  await db.query(`update conversations set updated_at = now() where id = $1`, [conversationId]);
}

export async function loadHistory(db: Database, conversationId: string, limit = 30): Promise<StoredMessage[]> {
  const { rows } = await db.query<{ role: StoredMessage['role']; content: unknown }>(
    `select role, content from messages where conversation_id = $1 order by id desc limit ${limit}`,
    [conversationId],
  );
  return rows.reverse();
}

export async function logToolCall(
  db: Database,
  input: {
    conversationId: string | null;
    userId: string;
    name: string;
    args: unknown;
    result: unknown;
    ok: boolean;
    latencyMs: number;
  },
): Promise<void> {
  await db.query(
    `insert into tool_calls (conversation_id, user_id, name, args, result, ok, latency_ms) values ($1,$2,$3,$4::jsonb,$5::jsonb,$6,$7)`,
    [
      input.conversationId,
      input.userId,
      input.name,
      JSON.stringify(input.args ?? {}),
      JSON.stringify(input.result ?? null),
      input.ok,
      input.latencyMs,
    ],
  );
}

export async function recentToolCalls(
  db: Database,
  conversationId: string,
): Promise<{ name: string; ok: boolean; latency_ms: number }[]> {
  const { rows } = await db.query<{ name: string; ok: boolean; latency_ms: number }>(
    `select name, ok, latency_ms from tool_calls where conversation_id = $1 order by id`,
    [conversationId],
  );
  return rows;
}
