import type { Database } from './database.ts';
import type { Diet, User } from '../domain/types.ts';

interface UserRow {
  id: string;
  email: string;
  password_hash: string;
  name: string;
  city: string;
  address: string;
  lat: number;
  lng: number;
  diet: Diet;
  allergens: string[];
  budget: number;
  is_eval: boolean;
}

const COLUMNS = 'id, email, password_hash, name, city, address, lat, lng, diet, allergens, budget, is_eval';

function toUser(row: UserRow): User {
  return {
    id: row.id,
    email: row.email,
    name: row.name,
    city: row.city,
    address: row.address,
    lat: Number(row.lat),
    lng: Number(row.lng),
    diet: row.diet,
    allergens: row.allergens ?? [],
    budget: row.budget,
    is_eval: row.is_eval,
  };
}

export interface CreateUserInput {
  email: string;
  passwordHash: string;
  name: string;
  city: string;
  address: string;
  lat: number;
  lng: number;
  diet: Diet;
  allergens: string[];
  budget: number;
  isEval?: boolean;
}

export async function createUser(db: Database, input: CreateUserInput): Promise<User> {
  const { rows } = await db.query<UserRow>(
    `insert into users (email, password_hash, name, city, address, lat, lng, diet, allergens, budget, is_eval)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
     returning ${COLUMNS}`,
    [
      input.email.toLowerCase(),
      input.passwordHash,
      input.name,
      input.city,
      input.address,
      input.lat,
      input.lng,
      input.diet,
      input.allergens,
      input.budget,
      input.isEval ?? false,
    ],
  );
  return toUser(rows[0]);
}

export async function findUserByEmail(db: Database, email: string): Promise<(User & { password_hash: string }) | null> {
  const { rows } = await db.query<UserRow>(`select ${COLUMNS} from users where email = $1`, [email.toLowerCase()]);
  if (rows.length === 0) return null;
  return { ...toUser(rows[0]), password_hash: rows[0].password_hash };
}

export async function findUserById(db: Database, id: string): Promise<User | null> {
  const { rows } = await db.query<UserRow>(`select ${COLUMNS} from users where id = $1`, [id]);
  return rows.length === 0 ? null : toUser(rows[0]);
}

export interface ProfilePatch {
  name?: string;
  city?: string;
  address?: string;
  lat?: number;
  lng?: number;
  diet?: Diet;
  allergens?: string[];
  budget?: number;
}

export async function updateProfile(db: Database, id: string, patch: ProfilePatch): Promise<User | null> {
  const fields: string[] = [];
  const values: unknown[] = [];
  const push = (column: string, value: unknown): void => {
    if (value === undefined) return;
    values.push(value);
    fields.push(`${column} = $${values.length}`);
  };
  push('name', patch.name);
  push('city', patch.city);
  push('address', patch.address);
  push('lat', patch.lat);
  push('lng', patch.lng);
  push('diet', patch.diet);
  push('allergens', patch.allergens);
  push('budget', patch.budget);
  if (fields.length === 0) return findUserById(db, id);
  values.push(id);
  const { rows } = await db.query<UserRow>(
    `update users set ${fields.join(', ')}, updated_at = now() where id = $${values.length} returning ${COLUMNS}`,
    values,
  );
  return rows.length === 0 ? null : toUser(rows[0]);
}

export interface SessionRow {
  token_hash: string;
  user_id: string;
  kind: string;
  expires_at: Date;
}

export async function createSession(
  db: Database,
  input: { tokenHash: string; userId: string; kind: 'web' | 'mcp' | 'eval'; expiresAt: Date },
): Promise<void> {
  await db.query(
    `insert into sessions (token_hash, user_id, kind, expires_at) values ($1,$2,$3,$4)`,
    [input.tokenHash, input.userId, input.kind, input.expiresAt],
  );
}

export async function findSessionUser(db: Database, tokenHash: string): Promise<User | null> {
  const { rows } = await db.query<UserRow>(
    `select u.id, u.email, u.password_hash, u.name, u.city, u.address, u.lat, u.lng, u.diet, u.allergens, u.budget, u.is_eval
       from sessions s join users u on u.id = s.user_id
      where s.token_hash = $1 and s.expires_at > now()`,
    [tokenHash],
  );
  if (rows.length === 0) return null;
  void db.query(`update sessions set last_used_at = now() where token_hash = $1`, [tokenHash]).catch(() => {});
  return toUser(rows[0]);
}

export async function deleteSession(db: Database, tokenHash: string): Promise<void> {
  await db.query(`delete from sessions where token_hash = $1`, [tokenHash]);
}
