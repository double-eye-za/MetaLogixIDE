/**
 * Contract tests for the per-shell bearer identity registry: issue → bind → resolve, reissue revokes the
 * previous token, generation-scoped revocation, refusal of unknown/empty/malformed tokens, a fresh registry
 * refusing old tokens, skip-file paths keyed by a separate random id, and no token in any log call.
 */
import { join } from 'node:path';
import log from 'electron-log/main';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createIdentityRegistry, type IdentityRegistry } from '@main/agent-bus/identity-registry';

const RUN_DIR = '/home/u/.metaide/agent-bus/run';
const A = { projectId: 1, shellIndex: 0 };
const B = { projectId: 1, shellIndex: 1 };

let reg: IdentityRegistry;

beforeEach(() => {
  reg = createIdentityRegistry({ runDir: RUN_DIR });
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('issue', () => {
  it('mints a 256-bit base64url token and a separate shell id', () => {
    const { token, shellId } = reg.issue(A);
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(shellId).toMatch(/^[a-f0-9]{32}$/);
    expect(shellId).not.toBe(token);
    expect(token).not.toContain(shellId);
  });

  it('mints a different token and id every time', () => {
    const first = reg.issue(A);
    const second = reg.issue(B);
    expect(second.token).not.toBe(first.token);
    expect(second.shellId).not.toBe(first.shellId);
  });

  it('a pending token (not yet bound to a generation) does not resolve', () => {
    const { token } = reg.issue(A);
    expect(reg.resolve(token)).toBeNull();
  });
});

describe('bind + resolve', () => {
  it('resolves a bound token to its shell', () => {
    const { token } = reg.issue(A);
    reg.bind(A, 'gen-1');
    expect(reg.resolve(token)).toEqual(A);
  });

  it('keeps two shells apart', () => {
    const a = reg.issue(A);
    reg.bind(A, 'gen-a');
    const b = reg.issue(B);
    reg.bind(B, 'gen-b');
    expect(reg.resolve(a.token)).toEqual(A);
    expect(reg.resolve(b.token)).toEqual(B);
  });

  it('bind without a pending issue is a no-op', () => {
    reg.bind(A, 'gen-1');
    expect(reg.current(A)).toBeNull();
  });

  it('does not rebind an already bound identity to a later generation', () => {
    const { token } = reg.issue(A);
    reg.bind(A, 'gen-1');
    reg.bind(A, 'gen-2');
    expect(reg.revoke('gen-2')).toBeNull();
    expect(reg.resolve(token)).toEqual(A);
  });

  it.each([
    ['empty', ''],
    ['unknown', 'x'.repeat(43)],
    ['over-long', 'a'.repeat(4096)],
    ['undefined', undefined],
    ['null', null],
  ])('refuses an %s token', (_label, token) => {
    reg.issue(A);
    reg.bind(A, 'gen-1');
    expect(reg.resolve(token)).toBeNull();
  });

  it('refuses a token that differs in one character', () => {
    const { token } = reg.issue(A);
    reg.bind(A, 'gen-1');
    const flipped = `${token.slice(0, -1)}${token.endsWith('A') ? 'B' : 'A'}`;
    expect(reg.resolve(flipped)).toBeNull();
  });

  it('returns a copy, so a caller cannot rewrite the identity', () => {
    const { token } = reg.issue(A);
    reg.bind(A, 'gen-1');
    const got = reg.resolve(token)!;
    got.shellIndex = 9;
    expect(reg.resolve(token)).toEqual(A);
  });
});

describe('revocation', () => {
  it('reissue for the same shell revokes the previous token', () => {
    const old = reg.issue(A);
    reg.bind(A, 'gen-1');
    const fresh = reg.issue(A);
    reg.bind(A, 'gen-2');
    expect(reg.resolve(old.token)).toBeNull();
    expect(reg.resolve(fresh.token)).toEqual(A);
  });

  it('exit revokes the token bound to that generation', () => {
    const { token } = reg.issue(A);
    reg.bind(A, 'gen-1');
    reg.revoke('gen-1');
    expect(reg.resolve(token)).toBeNull();
    expect(reg.current(A)).toBeNull();
  });

  it("a late exit of the old generation leaves the replacement's token valid", () => {
    reg.issue(A);
    reg.bind(A, 'gen-1');
    const fresh = reg.issue(A);
    reg.bind(A, 'gen-2');
    reg.revoke('gen-1');
    expect(reg.resolve(fresh.token)).toEqual(A);
    expect(reg.current(A)?.generation).toBe('gen-2');
  });

  it('revoke of an unknown generation returns null', () => {
    expect(reg.revoke('nope')).toBeNull();
  });

  it("revoke returns the generation's shell and skip file, even after a reissue revoked its token", () => {
    const old = reg.issue(A);
    reg.bind(A, 'gen-1');
    reg.issue(A);
    expect(reg.revoke('gen-1')).toEqual({
      shell: A,
      skipFile: join(RUN_DIR, `${old.shellId}.skip`),
    });
  });

  it('a new registry instance (app restart) refuses every old token', () => {
    const { token } = reg.issue(A);
    reg.bind(A, 'gen-1');
    const restarted = createIdentityRegistry({ runDir: RUN_DIR });
    expect(restarted.resolve(token)).toBeNull();
  });
});

describe('skip file and connection state', () => {
  it("skipFilePath is <runDir>/<shellId>.skip for the shell's latest issue", () => {
    reg.issue(A);
    const latest = reg.issue(A);
    expect(reg.skipFilePath(A)).toBe(join(RUN_DIR, `${latest.shellId}.skip`));
  });

  it('skipFilePath is null for a shell never issued', () => {
    expect(reg.skipFilePath(B)).toBeNull();
  });

  it('current reports the generation and flips connected on the first resolve', () => {
    const { token } = reg.issue(A);
    expect(reg.current(A)).toMatchObject({ generation: null, connected: false });
    reg.bind(A, 'gen-1');
    expect(reg.current(A)).toMatchObject({ generation: 'gen-1', connected: false });
    reg.resolve(token);
    expect(reg.current(A)).toMatchObject({ generation: 'gen-1', connected: true });
  });

  it('a refused token does not mark the shell connected', () => {
    reg.issue(A);
    reg.bind(A, 'gen-1');
    reg.resolve('wrong');
    expect(reg.current(A)?.connected).toBe(false);
  });
});

describe('logging', () => {
  it('never passes the token to any log call', () => {
    const spies = (['error', 'warn', 'info', 'verbose', 'debug', 'silly', 'log'] as const).map(
      (level) => vi.spyOn(log, level).mockImplementation(() => undefined),
    );
    const { token } = reg.issue(A);
    reg.bind(A, 'gen-1');
    reg.bind(B, 'gen-x');
    reg.resolve(token);
    reg.resolve(`${token}x`);
    reg.issue(A);
    reg.revoke('gen-1');
    const calls = spies.flatMap((s) => s.mock.calls);
    expect(calls.length).toBeGreaterThan(0);
    for (const call of calls) expect(JSON.stringify(call)).not.toContain(token);
  });
});
