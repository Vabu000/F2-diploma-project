import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const envPath = path.join(root, '.env');
if (existsSync(envPath)) process.loadEnvFile(envPath);
const url = process.env.PG_INTEGRATION_URL ?? process.env.DATABASE_URL ?? 'postgres://coffee:coffee@localhost:5432/coffee';
const result = spawnSync(process.execPath, ['--test', 'src/postgres.integration.test.js'], {
  cwd: root,
  env: { ...process.env, PG_INTEGRATION_URL: url },
  stdio: 'inherit',
});
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
