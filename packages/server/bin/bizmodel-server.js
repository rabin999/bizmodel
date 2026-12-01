#!/usr/bin/env node
// Bin wrapper: runs the compiled server CLI (`npm run build` at the repository root first).
let main;
try {
  ({ main } = await import('../dist/cli.js'));
} catch (error) {
  if (error?.code !== 'ERR_MODULE_NOT_FOUND') throw error;
  console.error('bizmodel-server: the package is not built. Run `npm run build` at the repository root.');
  process.exit(1);
}

main(process.argv.slice(2)).then(
  (code) => {
    if (typeof code === 'number') process.exitCode = code;
  },
  (error) => {
    console.error(`bizmodel-server: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  },
);
