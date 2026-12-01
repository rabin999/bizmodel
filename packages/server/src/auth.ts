/**
 * Users, passwords and sessions with Node built-ins only (ADR-0006).
 *
 * - Passwords: scrypt (N=16384, r=8, p=1, 32 bytes) with a 16-byte random salt, compared in
 *   constant time. Stored as `scrypt$16384$8$1$<salt b64>$<hash b64>`.
 * - Sessions: a signed cookie `bm_session=<payload>.<HMAC-SHA256>`, payload = base64url JSON
 *   `{ u: userId, e: expiry ms, n: nonce }`. The secret is `<data>/secret.key` (0600). Logging out
 *   revokes the nonce. The user's role is read from `users.json` on every request, so a changed
 *   role or a removed user takes effect at once.
 * - Storage: `<data>/users.json` (0600), written through a temp file and a rename.
 */
import { createHmac, randomBytes, scrypt as scryptCb, timingSafeEqual, type ScryptOptions } from 'node:crypto';
import { chmod, mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { isRole, type Role } from '@bizmodel/collab';

export interface User {
  readonly id: string;
  readonly email: string;
  readonly name: string;
  readonly role: Role;
  readonly password: string;
}

export type PublicUser = Omit<User, 'password'>;

const SCRYPT = { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 } as const;
const KEYLEN = 32;
export const MIN_PASSWORD = 10;
export const SESSION_MS = 12 * 60 * 60 * 1000;
export const COOKIE = 'bm_session';

function scrypt(password: string, salt: Buffer, options: ScryptOptions): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scryptCb(password, salt, KEYLEN, options, (err, key) => (err === null ? resolve(key) : reject(err)));
  });
}

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const key = await scrypt(password, salt, SCRYPT);
  return `scrypt$${SCRYPT.N}$${SCRYPT.r}$${SCRYPT.p}$${salt.toString('base64')}$${key.toString('base64')}`;
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const parts = stored.split('$');
  if (parts.length !== 6 || parts[0] !== 'scrypt') return false;
  const [N, r, p] = [Number(parts[1]), Number(parts[2]), Number(parts[3])];
  if (![N, r, p].every((n) => Number.isInteger(n) && n > 0) || N > 1 << 20) return false;
  const salt = Buffer.from(parts[4]!, 'base64');
  const expected = Buffer.from(parts[5]!, 'base64');
  const key = await scrypt(password, salt, { N, r, p, maxmem: SCRYPT.maxmem });
  return key.length === expected.length && timingSafeEqual(key, expected);
}

/** A fixed hash, used so that an unknown email costs the same time as a wrong password. */
let dummy: string | undefined;
export async function dummyVerify(password: string): Promise<void> {
  dummy ??= await hashPassword('not-a-real-password');
  await verifyPassword(password, dummy);
}

export function validEmail(email: unknown): email is string {
  return typeof email === 'string' && email.length <= 200 && /^[^\s@]+@[^\s@]+$/.test(email);
}

export class UserStore {
  constructor(private readonly dataDir: string) {}

  private get file(): string {
    return join(this.dataDir, 'users.json');
  }

  async all(): Promise<User[]> {
    try {
      const raw = JSON.parse(await readFile(this.file, 'utf8')) as { users?: User[] };
      return Array.isArray(raw.users) ? raw.users : [];
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') return [];
      throw e;
    }
  }

  async byEmail(email: string): Promise<User | undefined> {
    const e = email.trim().toLowerCase();
    return (await this.all()).find((u) => u.email === e);
  }

  async byId(id: string): Promise<User | undefined> {
    return (await this.all()).find((u) => u.id === id);
  }

  async add(input: { email: string; name: string; role: Role; password: string }): Promise<PublicUser> {
    if (!validEmail(input.email)) throw new Error('a valid email is required');
    if (!isRole(input.role)) throw new Error('role must be owner, editor or reviewer');
    if (typeof input.name !== 'string' || input.name.trim() === '' || input.name.length > 100) throw new Error('a name (at most 100 characters) is required');
    if (typeof input.password !== 'string' || input.password.length < MIN_PASSWORD || input.password.length > 200) {
      throw new Error(`the password must have ${MIN_PASSWORD} to 200 characters`);
    }
    const users = await this.all();
    const email = input.email.trim().toLowerCase();
    if (users.some((u) => u.email === email)) throw new Error('a user with that email exists');
    const user: User = { id: `user-${randomBytes(6).toString('hex')}`, email, name: input.name.trim(), role: input.role, password: await hashPassword(input.password) };
    await this.save([...users, user]);
    return publicUser(user);
  }

  private async save(users: User[]): Promise<void> {
    await mkdir(this.dataDir, { recursive: true });
    const tmp = `${this.file}.tmp-${randomBytes(4).toString('hex')}`;
    await writeFile(tmp, `${JSON.stringify({ users }, null, 2)}\n`, { mode: 0o600 });
    await rename(tmp, this.file);
    await chmod(this.file, 0o600);
  }
}

export function publicUser(u: User): PublicUser {
  return { id: u.id, email: u.email, name: u.name, role: u.role };
}

/** Reads `<data>/secret.key`, creating it (0600) on first use. */
export async function loadSecret(dataDir: string): Promise<Buffer> {
  const file = join(dataDir, 'secret.key');
  try {
    const hex = (await readFile(file, 'utf8')).trim();
    if (/^[0-9a-f]{64}$/.test(hex)) return Buffer.from(hex, 'hex');
    throw new Error(`${file} is not a 32-byte hex secret`);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
  }
  await mkdir(dataDir, { recursive: true });
  const secret = randomBytes(32);
  await writeFile(file, `${secret.toString('hex')}\n`, { mode: 0o600, flag: 'wx' });
  return secret;
}

export class Sessions {
  private readonly revoked = new Set<string>();
  constructor(
    private readonly secret: Buffer,
    private readonly now: () => number = () => Date.now(),
  ) {}

  private sign(payload: string): string {
    return createHmac('sha256', this.secret).update(payload).digest('base64url');
  }

  issue(userId: string): string {
    const payload = Buffer.from(JSON.stringify({ u: userId, e: this.now() + SESSION_MS, n: randomBytes(12).toString('base64url') })).toString('base64url');
    return `${payload}.${this.sign(payload)}`;
  }

  /** The user id of a valid, unexpired, unrevoked cookie value. */
  verify(value: string | undefined): string | undefined {
    if (value === undefined || value.length > 1000) return undefined;
    const dot = value.indexOf('.');
    if (dot <= 0) return undefined;
    const payload = value.slice(0, dot);
    const sig = Buffer.from(value.slice(dot + 1));
    const good = Buffer.from(this.sign(payload));
    if (sig.length !== good.length || !timingSafeEqual(sig, good)) return undefined;
    let data: { u?: unknown; e?: unknown; n?: unknown };
    try {
      data = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as typeof data;
    } catch {
      return undefined;
    }
    if (typeof data.u !== 'string' || typeof data.e !== 'number' || typeof data.n !== 'string') return undefined;
    if (data.e <= this.now() || this.revoked.has(data.n)) return undefined;
    return data.u;
  }

  revoke(value: string | undefined): void {
    if (value === undefined || this.verify(value) === undefined) return;
    const payload = value.slice(0, value.indexOf('.'));
    const data = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as { n: string };
    this.revoked.add(data.n);
  }
}

export function readCookie(header: string | undefined, name: string): string | undefined {
  if (header === undefined) return undefined;
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i < 0) continue;
    if (part.slice(0, i).trim() === name) return part.slice(i + 1).trim();
  }
  return undefined;
}
