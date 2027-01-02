/**
 * Silence the one unhandled rejection that fsevents 2.3.3 throws under
 * Electron: `TypeError: Cannot read properties of undefined (reading
 * 'SinceNow')` out of `fsevents/fsevents.js:22`. Its native binary is
 * built against Node's ABI; Electron's runtime loads the .node but
 * `Native.flags` comes back undefined, so every chokidar.watch attempt
 * trips the loader before chokidar can swallow it.
 *
 * Chokidar falls back to libuv's `fs.watch` (which is itself FSEvents on
 * macOS), so file watching keeps working — the noise is purely diagnostic.
 * We drop exactly this one error pattern and leave every other unhandled
 * rejection to electron-log's default handler.
 *
 * Why a filter instead of a `process.on('unhandledRejection')` listener:
 * electron-log's `errorHandler.startCatching()` registers its own
 * unhandledRejection listener that writes to `main.log` unconditionally.
 * A second listener cannot stop the first from firing; the only hook that
 * actually suppresses the write is `errorHandler.setOptions({ onError })`
 * — returning `false` skips `logFn`, which is the only path that logs.
 * The declared return type is `void`, but the ErrorHandler explicitly
 * checks `if (result === false) return` before logging, so the cast of the
 * whole callback is safe.
 */
import log from 'electron-log/main';

const PATTERN = /Cannot read properties of undefined \(reading 'SinceNow'\)/;

export function installFseventsNoiseFilter(): () => void {
  let loggedOnce = false;
  log.errorHandler.setOptions({
    onError: ((info: { error: Error }) => {
      const message = info.error instanceof Error ? info.error.message : String(info.error);
      if (!PATTERN.test(message)) return undefined;
      if (!loggedOnce) {
        log.info('[fsevents] native module incompatible under Electron — chokidar falls back to fs.watch; suppressing further errors');
        loggedOnce = true;
      }
      return false;
    }) as never,
  });
  return () => log.errorHandler.setOptions({ onError: undefined as never });
}
