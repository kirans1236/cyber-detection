import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

// Set DATA_DIR to a persistent volume when deploying (e.g. /var/data).
export const DATA_DIR = process.env.DATA_DIR
  ? path.resolve(process.env.DATA_DIR)
  : path.join(__dirname, "data");

try {
  fs.mkdirSync(DATA_DIR, { recursive: true });
} catch (e) {
  console.error(`Could not create data directory ${DATA_DIR}:`, e.message);
}

/** Returns parsed JSON, or `fallback` when the file is missing or corrupt. */
export function readJson(name, fallback = null) {
  try {
    return JSON.parse(fs.readFileSync(path.join(DATA_DIR, name), "utf8"));
  } catch {
    return fallback;
  }
}

/** Atomic write (temp file + rename) so a crash never leaves half a file. */
export function writeJson(name, value) {
  const file = path.join(DATA_DIR, name);
  const tmp = `${file}.${process.pid}.tmp`;
  try {
    fs.writeFileSync(tmp, JSON.stringify(value, null, 2));
    fs.renameSync(tmp, file);
    return true;
  } catch (e) {
    console.error(`Could not save ${name}:`, e.message);
    try { fs.unlinkSync(tmp); } catch { /* ignore */ }
    return false;
  }
}
