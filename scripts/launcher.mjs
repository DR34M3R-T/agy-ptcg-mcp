import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = fs.realpathSync(path.dirname(__filename));
const pluginRoot = path.resolve(__dirname, '..');

const candidates = [
  process.env.PTCG_MCP_ENTRY,
  path.resolve(pluginRoot, 'dist', 'index.js'),
].filter(Boolean);

const entry = candidates.find((p) => fs.existsSync(p));

if (!entry) {
  console.error(
    `[agy-ptcg-mcp] Could not locate dist/index.js. Run "npm install && npm run build" inside ${pluginRoot}. Checked:\n${candidates.join('\n')}`
  );
  process.exit(1);
}

const child = spawn(process.execPath, [entry], {
  stdio: 'inherit',
  env: {
    ...process.env,
    QUAXLY_MCP_URL: process.env.QUAXLY_MCP_URL || 'http://127.0.0.1:27182',
  },
});

for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
  process.on(sig, () => {
    if (!child.killed) child.kill(sig);
  });
}

child.on('exit', (code, signal) => {
  if (signal) {
    process.kill(process.pid, signal);
    return;
  }
  process.exit(code ?? 0);
});
