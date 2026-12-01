#!/usr/bin/env node
/**
 * The web app and the collaboration server together, on ONE origin (team mode in development):
 *
 *   BIZMODEL_PASSWORD=… npm run dev:team [-- --data <dir>] [--port 5191] [--server-port 8787]
 *
 * - builds the packages the app and the server need;
 * - prepares the server's data folder (default `.bizmodel-dev/`, git-ignored): when it has no users
 *   yet, an owner, an editor and a reviewer (`owner@example.local`, `editor@example.local`,
 *   `reviewer@example.local`, all with BIZMODEL_PASSWORD), and the POC shop as project `shop`;
 * - starts `bizmodel-server serve` on 127.0.0.1 and the Vite dev server with `/api` proxied to it,
 *   so the browser sees one origin (the session cookie is SameSite=Strict).
 *
 * Stop with Ctrl+C (both stop).
 */
import { spawn, execFileSync } from 'node:child_process';
import { cpSync, existsSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const arg = (name, fallback) => { const i = process.argv.indexOf(name); return i < 0 ? fallback : process.argv[i + 1]; };
const data = resolve(arg('--data', join(root, '.bizmodel-dev')));
const port = arg('--port', '5191');
const serverPort = arg('--server-port', '8787');
const password = process.env.BIZMODEL_PASSWORD;
if (password === undefined || password.length < 8) {
  process.stderr.write('dev-team: set BIZMODEL_PASSWORD (8+ characters): the demo users are created with it\n');
  process.exit(2);
}

execFileSync('npm', ['run', 'build', '-w', '@lila-modeler/engine', '-w', '@bizmodel/model', '-w', '@bizmodel/exec', '-w', '@bizmodel/collab', '-w', '@bizmodel/agent', '-w', '@bizmodel/server'], { cwd: root, stdio: 'inherit' });

const cli = join(root, 'packages/server/bin/bizmodel-server.js');
const run = (args) => execFileSync(process.execPath, [cli, ...args], { cwd: root, stdio: 'inherit', env: process.env });
const hasUsers = existsSync(join(data, 'users.json'));
if (!hasUsers) {
  run(['init', data, '--email', 'owner@example.local', '--name', 'Olga (owner)']);
  run(['add-user', data, '--email', 'editor@example.local', '--role', 'editor', '--name', 'Ed (editor)']);
  run(['add-user', data, '--email', 'reviewer@example.local', '--role', 'reviewer', '--name', 'Rita (reviewer)']);
}
const projects = join(data, 'projects');
if (!existsSync(projects) || readdirSync(projects).length === 0) {
  cpSync(join(root, 'examples/poc-business/shop'), join(projects, 'shop'), { recursive: true, filter: (src) => !src.includes(`${join('shop', 'versions')}`) });
}

const children = [];
const start = (cmd, args, options) => {
  const child = spawn(cmd, args, { stdio: 'inherit', ...options });
  children.push(child);
  child.on('exit', (code) => { for (const c of children) if (c !== child) c.kill(); process.exitCode = code ?? 0; });
  return child;
};
start(process.execPath, [cli, 'serve', data, '--port', serverPort, '--host', '127.0.0.1'], { cwd: root });
start('npx', ['vite', '--port', port, '--strictPort'], { cwd: join(root, 'apps/web'), env: { ...process.env, BIZMODEL_SERVER: `http://127.0.0.1:${serverPort}` } });
process.stdout.write(`dev-team: open http://localhost:${port}/ — sign in as owner@ / editor@ / reviewer@example.local\n`);
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => { for (const c of children) c.kill(); });
