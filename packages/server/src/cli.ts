/**
 * `bizmodel-server`:
 *
 *   bizmodel-server init <data-dir> --email <email> [--name <name>]   create the data folder and the owner
 *   bizmodel-server add-user <data-dir> --email <email> --role owner|editor|reviewer [--name <name>]
 *   bizmodel-server serve <data-dir> [--port 8787] [--host 127.0.0.1] [--secure-cookie]
 *
 * Passwords are read from the BIZMODEL_PASSWORD environment variable (never from the command
 * line, where other users could see them in the process list).
 */
import { isRole } from '@bizmodel/collab';
import { loadSecret, UserStore } from './auth.js';
import { createBizmodelServer } from './server.js';

const USAGE = `usage:
  bizmodel-server init <data-dir> --email <email> [--name <name>]
  bizmodel-server add-user <data-dir> --email <email> --role owner|editor|reviewer [--name <name>]
  bizmodel-server serve <data-dir> [--port 8787] [--host 127.0.0.1] [--secure-cookie]
The password comes from the BIZMODEL_PASSWORD environment variable.`;

function flag(argv: readonly string[], name: string): string | undefined {
  const i = argv.indexOf(name);
  return i < 0 ? undefined : argv[i + 1];
}

export async function main(argv: readonly string[]): Promise<number | undefined> {
  const [command, dataDir] = argv;
  if (dataDir === undefined || dataDir.startsWith('--')) {
    process.stderr.write(`${USAGE}\n`);
    return 2;
  }
  if (command === 'init' || command === 'add-user') {
    const email = flag(argv, '--email');
    const role = command === 'init' ? 'owner' : flag(argv, '--role');
    const password = process.env['BIZMODEL_PASSWORD'];
    if (email === undefined || !isRole(role) || password === undefined) {
      process.stderr.write(`${USAGE}\n`);
      return 2;
    }
    const store = new UserStore(dataDir);
    if (command === 'init') {
      if ((await store.all()).length > 0) {
        process.stderr.write('bizmodel-server: this data folder already has users; use add-user\n');
        return 1;
      }
      await loadSecret(dataDir);
    }
    const user = await store.add({ email, name: flag(argv, '--name') ?? email, role, password });
    process.stdout.write(`created ${user.role} ${user.email} (${user.id})\n`);
    return 0;
  }
  if (command === 'serve') {
    const port = Number(flag(argv, '--port') ?? 8787);
    const host = flag(argv, '--host') ?? '127.0.0.1';
    if (!Number.isInteger(port) || port < 0 || port > 65535) {
      process.stderr.write('bizmodel-server: --port must be 0-65535\n');
      return 2;
    }
    const { server } = await createBizmodelServer({ dataDir, secureCookie: argv.includes('--secure-cookie') });
    await new Promise<void>((resolve) => server.listen(port, host, resolve));
    process.stdout.write(`bizmodel-server listening on http://${host}:${port} (data: ${dataDir})\n`);
    return undefined;
  }
  process.stderr.write(`${USAGE}\n`);
  return 2;
}
