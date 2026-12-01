/**
 * Conformance adapters (EXT-13): how the runner hands an acceptance case to an implementation and
 * reads back what it did. Node only.
 *
 * - Command: `cmd:<program> [args…]`. The command line is split into words here (single and double
 *   quotes, backslash escapes) and started without a shell, so nothing in it is expanded. The case
 *   JSON goes to stdin; the result JSON is read from stdout. Model data never reaches the command
 *   line, the environment or a shell.
 * - HTTP: `http://…` or `https://…`. The case JSON is POSTed (`content-type: application/json`);
 *   the response body is the result JSON.
 * Both have a time limit and a size limit on what they read back.
 */
import { spawn } from 'node:child_process';

export interface AdapterLimits {
  /** Milliseconds per case (default 10 000). */
  readonly timeoutMs: number;
  /** Bytes of result read back (default 1 MiB). */
  readonly maxOutputBytes: number;
}

export const DEFAULT_LIMITS: AdapterLimits = { timeoutMs: 10_000, maxOutputBytes: 1024 * 1024 };

export class AdapterError extends Error {
  override readonly name = 'AdapterError';
  constructor(
    readonly code: 'E-ADAPTER-TIMEOUT' | 'E-ADAPTER-SIZE' | 'E-ADAPTER-EXIT' | 'E-ADAPTER-START' | 'E-ADAPTER-HTTP' | 'E-ADAPTER-JSON' | 'E-ADAPTER-SPEC',
    message: string,
  ) {
    super(message);
  }
}

export interface Adapter {
  /** What is executed, in words (for the report). */
  readonly description: string;
  readonly kind: 'command' | 'http';
  /** Sends the case text; resolves with the raw result text. */
  send(caseJson: string): Promise<string>;
}

/** Splits a command line into words like a POSIX shell would, without expanding anything. */
export function splitCommand(line: string): string[] {
  const words: string[] = [];
  let cur = '';
  let inWord = false;
  let quote: '"' | "'" | null = null;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]!;
    if (quote === "'") {
      if (ch === "'") quote = null;
      else cur += ch;
      continue;
    }
    if (quote === '"') {
      if (ch === '"') quote = null;
      else if (ch === '\\' && i + 1 < line.length && '"\\'.includes(line[i + 1]!)) cur += line[++i]!;
      else cur += ch;
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      inWord = true;
    } else if (ch === '\\' && i + 1 < line.length) {
      cur += line[++i]!;
      inWord = true;
    } else if (/\s/.test(ch)) {
      if (inWord) words.push(cur);
      cur = '';
      inWord = false;
    } else {
      cur += ch;
      inWord = true;
    }
  }
  if (quote !== null) throw new AdapterError('E-ADAPTER-SPEC', 'the command has an unclosed quote');
  if (inWord) words.push(cur);
  return words;
}

export function commandAdapter(argv: readonly string[], limits: AdapterLimits = DEFAULT_LIMITS, cwd: string = process.cwd()): Adapter {
  if (argv.length === 0) throw new AdapterError('E-ADAPTER-SPEC', 'the command is empty');
  const [program, ...args] = argv;
  return {
    kind: 'command',
    description: `command ${JSON.stringify(argv)} (no shell; case JSON on stdin, result JSON on stdout; ${limits.timeoutMs} ms, ${limits.maxOutputBytes} bytes)`,
    send(caseJson) {
      return new Promise<string>((resolve, reject) => {
        const child = spawn(program!, args, { cwd, shell: false, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
        const out: Buffer[] = [];
        let outBytes = 0;
        let err = '';
        let settled = false;
        const finish = (e: AdapterError | null, text?: string): void => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
          if (e !== null) reject(e);
          else resolve(text!);
        };
        const timer = setTimeout(() => finish(new AdapterError('E-ADAPTER-TIMEOUT', `no answer within ${limits.timeoutMs} ms; the process was stopped`)), limits.timeoutMs);
        child.on('error', (e) => finish(new AdapterError('E-ADAPTER-START', `could not start ${program}: ${e.message}`)));
        child.stdout.on('data', (b: Buffer) => {
          outBytes += b.length;
          if (outBytes > limits.maxOutputBytes) {
            finish(new AdapterError('E-ADAPTER-SIZE', `stdout is larger than ${limits.maxOutputBytes} bytes; the process was stopped`));
            return;
          }
          out.push(b);
        });
        child.stderr.on('data', (b: Buffer) => {
          if (err.length < 4096) err += b.toString('utf8').slice(0, 4096 - err.length);
        });
        child.on('close', (code, signal) => {
          if (code !== 0) {
            finish(new AdapterError('E-ADAPTER-EXIT', `exited with ${code === null ? `signal ${signal}` : `code ${code}`}${err.trim() === '' ? '' : `: ${err.trim()}`}`));
            return;
          }
          finish(null, Buffer.concat(out).toString('utf8'));
        });
        child.stdin.on('error', () => {
          /* the process may exit without reading stdin; its exit code tells */
        });
        child.stdin.end(caseJson, 'utf8');
      });
    },
  };
}

export function httpAdapter(url: string, limits: AdapterLimits = DEFAULT_LIMITS): Adapter {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new AdapterError('E-ADAPTER-SPEC', `not a URL: ${url}`);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') throw new AdapterError('E-ADAPTER-SPEC', `only http and https URLs: ${url}`);
  return {
    kind: 'http',
    description: `HTTP POST ${parsed.href} (case JSON as the body, result JSON as the response; ${limits.timeoutMs} ms, ${limits.maxOutputBytes} bytes)`,
    async send(caseJson) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), limits.timeoutMs);
      try {
        let res: Response;
        try {
          res = await fetch(parsed, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json' }, body: caseJson, signal: controller.signal, redirect: 'error' });
        } catch (e) {
          if (controller.signal.aborted) throw new AdapterError('E-ADAPTER-TIMEOUT', `no answer within ${limits.timeoutMs} ms`);
          throw new AdapterError('E-ADAPTER-HTTP', `request failed: ${(e as Error).message}`);
        }
        const chunks: Uint8Array[] = [];
        let bytes = 0;
        if (res.body !== null) {
          const reader = res.body.getReader();
          try {
            for (;;) {
              const { done, value } = await reader.read();
              if (done) break;
              bytes += value.length;
              if (bytes > limits.maxOutputBytes) {
                await reader.cancel();
                throw new AdapterError('E-ADAPTER-SIZE', `the response is larger than ${limits.maxOutputBytes} bytes`);
              }
              chunks.push(value);
            }
          } catch (e) {
            if (e instanceof AdapterError) throw e;
            if (controller.signal.aborted) throw new AdapterError('E-ADAPTER-TIMEOUT', `no answer within ${limits.timeoutMs} ms`);
            throw new AdapterError('E-ADAPTER-HTTP', `reading the response failed: ${(e as Error).message}`);
          }
        }
        const text = Buffer.concat(chunks).toString('utf8');
        if (!res.ok) throw new AdapterError('E-ADAPTER-HTTP', `HTTP ${res.status}${text.trim() === '' ? '' : `: ${text.trim().slice(0, 500)}`}`);
        return text;
      } finally {
        clearTimeout(timer);
      }
    },
  };
}

/** `cmd:<command line>` or an http(s) URL. */
export function adapterFromSpec(spec: string, limits: AdapterLimits = DEFAULT_LIMITS): Adapter {
  if (spec.startsWith('cmd:')) return commandAdapter(splitCommand(spec.slice(4)), limits);
  if (/^https?:\/\//i.test(spec)) return httpAdapter(spec, limits);
  throw new AdapterError('E-ADAPTER-SPEC', `unknown adapter ${JSON.stringify(spec)}: use cmd:"<command>" or an http(s):// URL`);
}
