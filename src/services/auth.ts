/**
 * Passwords and tokens.
 *
 * - Passwords: scrypt with a random per-user salt, stored as `scrypt$N$salt$hash`.
 * - Tokens: 32 random bytes, given to the client once, stored only as
 *   sha256(pepper + token). A database dump therefore cannot be replayed as a login.
 */
import { createHash, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import { config } from '../config.ts';
import type { Database } from '../db/database.ts';
import { createSession, deleteSession, findSessionUser, findUserByEmail } from '../db/users.ts';
import type { User } from '../domain/types.ts';

const SCRYPT_N = 16384;
const KEY_LENGTH = 64;

export function hashPassword(password: string): string {
  const salt = randomBytes(16).toString('hex');
  const hash = scryptSync(password, salt, KEY_LENGTH, { N: SCRYPT_N }).toString('hex');
  return `scrypt$${SCRYPT_N}$${salt}$${hash}`;
}

export function verifyPassword(password: string, stored: string): boolean {
  const [scheme, n, salt, hash] = stored.split('$');
  if (scheme !== 'scrypt' || !n || !salt || !hash) return false;
  const candidate = scryptSync(password, salt, KEY_LENGTH, { N: Number(n) });
  const expected = Buffer.from(hash, 'hex');
  return candidate.length === expected.length && timingSafeEqual(candidate, expected);
}

export function hashToken(token: string): string {
  return createHash('sha256').update(`${config.tokenPepper}:${token}`).digest('hex');
}

export interface IssuedToken {
  token: string;
  expires_at: Date;
}

export async function issueToken(
  db: Database,
  userId: string,
  kind: 'web' | 'mcp' | 'eval' = 'web',
  ttlDays = config.sessionTtlDays,
): Promise<IssuedToken> {
  const token = `twg_${randomBytes(24).toString('base64url')}`;
  const expires_at = new Date(Date.now() + ttlDays * 24 * 60 * 60 * 1000);
  await createSession(db, { tokenHash: hashToken(token), userId, kind, expiresAt: expires_at });
  return { token, expires_at };
}

export async function resolveToken(db: Database, token: string | null | undefined): Promise<User | null> {
  if (!token) return null;
  return findSessionUser(db, hashToken(token));
}

export async function revokeToken(db: Database, token: string): Promise<void> {
  await deleteSession(db, hashToken(token));
}

export async function authenticate(db: Database, email: string, password: string): Promise<User | null> {
  const user = await findUserByEmail(db, email);
  if (!user) return null;
  if (!verifyPassword(password, user.password_hash)) return null;
  const { password_hash: _ignored, ...rest } = user;
  return rest;
}
