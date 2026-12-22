import fs from 'node:fs';
import { pathToFileURL } from 'node:url';

/** True when the file was started directly with `node file.mjs` (works on Windows paths too). */
export function isMain(importMetaUrl) {
  if (!process.argv[1]) return false;
  try { return pathToFileURL(fs.realpathSync(process.argv[1])).href === importMetaUrl; } catch { return false; }
}
