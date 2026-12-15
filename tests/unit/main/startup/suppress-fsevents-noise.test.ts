/**
 * The fsevents-noise filter plugs into electron-log's `errorHandler.onError`
 * hook so the SinceNow TypeError never reaches `logFn`. We assert that:
 *   - installing registers an onError callback,
 *   - that callback returns `false` for the SinceNow pattern (which the
 *     ErrorHandler treats as "do not log"),
 *   - it logs the one-time explanation once no matter how many SinceNow
 *     rejections flow through,
 *   - it returns `undefined` for every other error so the default logger runs,
 *   - uninstall clears the callback.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

type OnError = (info: { error: unknown }) => unknown;

const logMock = vi.hoisted(() => {
  let onError: OnError | undefined;
  return {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
    errorHandler: {
      setOptions: vi.fn((opts: { onError?: OnError }) => { onError = opts.onError; }),
      get onError(): OnError | undefined { return onError; },
      reset(): void { onError = undefined; },
    },
  };
});
vi.mock('electron-log/main', () => ({ default: logMock }));

import { installFseventsNoiseFilter } from '@main/startup/suppress-fsevents-noise';

let uninstall: () => void;

beforeEach(() => {
  logMock.info.mockReset();
  logMock.errorHandler.setOptions.mockClear();
  logMock.errorHandler.reset();
  uninstall = installFseventsNoiseFilter();
});

afterEach(() => { uninstall(); });

describe('installFseventsNoiseFilter', () => {
  it('registers an onError callback with electron-log', () => {
    expect(logMock.errorHandler.setOptions).toHaveBeenCalledTimes(1);
    expect(typeof logMock.errorHandler.onError).toBe('function');
  });

  it('returns false for the SinceNow TypeError — the ErrorHandler then skips logFn', () => {
    const err = new TypeError("Cannot read properties of undefined (reading 'SinceNow')");
    const result = logMock.errorHandler.onError!({ error: err });
    expect(result).toBe(false);
    expect(logMock.info).toHaveBeenCalledTimes(1);
    expect(logMock.info.mock.calls[0]?.[0]).toMatch(/fsevents/);
  });

  it('logs the explanation only once across many SinceNow rejections', () => {
    const err = new TypeError("Cannot read properties of undefined (reading 'SinceNow')");
    for (let i = 0; i < 12; i++) logMock.errorHandler.onError!({ error: err });
    expect(logMock.info).toHaveBeenCalledTimes(1);
  });

  it('returns undefined for other errors so the default logger runs', () => {
    const other = new Error('some other failure');
    const result = logMock.errorHandler.onError!({ error: other });
    expect(result).toBeUndefined();
    expect(logMock.info).not.toHaveBeenCalled();
  });

  it('handles non-Error reasons without throwing (string, null)', () => {
    expect(() => {
      logMock.errorHandler.onError!({ error: 'plain string' as unknown as Error });
      logMock.errorHandler.onError!({ error: null as unknown as Error });
    }).not.toThrow();
    expect(logMock.info).not.toHaveBeenCalled();
  });

  it('uninstall clears the onError callback', () => {
    uninstall();
    expect(logMock.errorHandler.setOptions).toHaveBeenLastCalledWith({ onError: undefined });
  });
});
