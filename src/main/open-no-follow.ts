/** Opens a file for reading, but never through a link that stands in its place. */
import { closeSync, constants, fstatSync, lstatSync, openSync } from 'node:fs';

/** Throws `ELOOP` for a link, as the system does where it knows O_NOFOLLOW. */
export function openNoFollow(path: string, platform: NodeJS.Platform = process.platform): number {
  if (platform !== 'win32') return openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  // Windows has no such flag and opens what the link leads to. Compared after opening, so that a file swapped for a link is noticed, too.
  const fd = openSync(path, constants.O_RDONLY);
  try {
    const entry = lstatSync(path, { bigint: true });
    const opened = fstatSync(fd, { bigint: true });
    if (!entry.isSymbolicLink() && entry.ino === opened.ino && entry.dev === opened.dev) return fd;
  } catch (error) { closeSync(fd); throw error; }
  closeSync(fd);
  throw Object.assign(new Error(`ELOOP: a link stands at '${path}'`), { code: 'ELOOP' });
}
