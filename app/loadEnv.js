// Simple .env loader, extracted from server.js so it can run BEFORE any module
// that reads process.env at import time.
//
// ES modules evaluate the whole import graph before the importing module's own
// body, so a loader inlined in server.js runs too late for services/modelClient.js
// to see ANALYZE_TIMEOUT_MS and friends. Importing this module from both places
// fixes the ordering; the body is idempotent so a second import is a no-op.
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

let loaded = false;

export const loadLocalEnv = () => {
  if (loaded) return;
  loaded = true;
  const envPath = path.join(__dirname, '.env.local');
  if (!fs.existsSync(envPath)) return;
  const envConfig = fs.readFileSync(envPath, 'utf-8');
  envConfig.split('\n').forEach(line => {
    const separatorIndex = line.indexOf('=');
    if (separatorIndex > 0) {
      const key = line.slice(0, separatorIndex).trim();
      let value = line.slice(separatorIndex + 1).trim();
      if (
        (value.startsWith('"') && value.endsWith('"'))
        || (value.startsWith("'") && value.endsWith("'"))
      ) {
        value = value.slice(1, -1);
      }
      if (key) process.env[key] = value;
    }
  });
};

loadLocalEnv();
