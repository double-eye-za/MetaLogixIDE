/**
 * Lets tests clean up after themselves on Windows. `rmSync` stops there at read-only files with EPERM,
 * and every object of a Git repository is one. Only calls from test files get the help: the app itself
 * has to delete such folders in a way that works for people, and its tests should say when it doesn't.
 * A file that a test still holds open can't be deleted there at all. It then stays in the temp folder.
 */
import fs, { type RmOptions } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve, sep } from 'node:path';

const TEST_FILE = /[\\/](?:tests|__tests__)[\\/]/;

function makeWritable(path: string): void {
  const stat = fs.lstatSync(path, { throwIfNoEntry: false });
  if (!stat || stat.isSymbolicLink()) return;
  if (stat.isDirectory()) for (const name of fs.readdirSync(path)) makeWritable(join(path, name));
  else if (!(stat.mode & 0o200)) fs.chmodSync(path, 0o666);
}

if (process.platform === 'win32') {
  const { rmSync } = fs;
  fs.rmSync = (path, options?: RmOptions) => {
    const caller = new Error().stack?.split('\n')[2] ?? '';
    try { rmSync(path, options); }
    catch (error) {
      if (!options?.recursive || !TEST_FILE.test(caller)) throw error;
      makeWritable(String(path));
      // A program that just ended may hold its folder a moment longer.
      try { rmSync(path, { ...options, maxRetries: 4, retryDelay: 50 }); }
      catch (held) { if (!resolve(String(path)).startsWith(tmpdir() + sep)) throw held; }
    }
  };
  syncBuiltinESMExports();
}
