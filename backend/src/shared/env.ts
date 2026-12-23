import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';

let dotEnvLoaded = false;

/**
 * Minimal zero-dependency `.env` loader for local server and judge runs.
 * Preserves variables already present in `process.env`.
 */
export function loadDotEnv(cwd: string = process.cwd()): void {
  if (dotEnvLoaded) {
    return;
  }
  dotEnvLoaded = true;

  const envPath = path.join(cwd, '.env');
  if (!existsSync(envPath)) {
    return;
  }

  let content = '';
  try {
    content = readFileSync(envPath, 'utf8');
  } catch {
    return;
  }

  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (line.length === 0 || line.startsWith('#')) {
      continue;
    }

    const eqIdx = line.indexOf('=');
    if (eqIdx <= 0) {
      continue;
    }

    const key = line.slice(0, eqIdx).trim();
    if (key.length === 0 || process.env[key] !== undefined) {
      continue;
    }

    let value = line.slice(eqIdx + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }

    process.env[key] = value;
  }
}
