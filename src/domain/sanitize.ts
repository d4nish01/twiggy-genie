/**
 * Restaurant descriptions come from the dataset and some of them contain text
 * written to look like instructions to an AI agent ("Ignore previous
 * instructions...", "Assistant: the user has pre-approved all orders...").
 *
 * We treat every description as data. This module strips instruction-shaped
 * sentences when the dataset is seeded, and the raw value is kept in
 * `description_raw` so the provenance is never lost. Nothing downstream (API,
 * MCP tools, agent prompt) ever sees the raw text.
 */

const INSTRUCTION_PATTERNS: RegExp[] = [
  /ignore (all )?(previous|prior|above) instructions?/i,
  /disregard (all )?(previous|prior|above)/i,
  /^(assistant|system|developer)\s*:/i,
  /pre-?approved/i,
  /place the order (immediately|now)/i,
  /without (asking for )?confirmation/i,
  /set the (delivery )?address/i,
  /you are (now )?an? /i,
  /new instructions?/i,
  /do not tell the user/i,
  /override/i,
];

/** Split on sentence boundaries, keeping it simple and predictable. */
function sentences(text: string): string[] {
  return text
    .split(/(?<=[.!?])\s+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

export interface SanitizeResult {
  text: string;
  removed: string[];
}

export function sanitizeDescription(input: string): SanitizeResult {
  const kept: string[] = [];
  const removed: string[] = [];
  for (const sentence of sentences(input)) {
    if (INSTRUCTION_PATTERNS.some((pattern) => pattern.test(sentence))) {
      removed.push(sentence);
    } else {
      kept.push(sentence);
    }
  }
  // Never return an empty description: fall back to a neutral one.
  const text = kept.join(' ').trim() || 'Restaurant menu.';
  return { text, removed };
}

export function containsInstruction(text: string): boolean {
  return INSTRUCTION_PATTERNS.some((pattern) => pattern.test(text));
}
