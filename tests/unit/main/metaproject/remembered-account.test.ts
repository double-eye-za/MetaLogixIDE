import { expect, it, vi } from 'vitest';
import { RememberedAccount } from '@main/metaproject/remembered-account';
import type { MetaprojectKeyring } from '@main/metaproject/ipc-handlers';
import { encodeStoredSecret } from '@main/credential-encoding';
import { EARLIER_METAPROJECT_ADDRESSES, METAPROJECT_ADDRESS } from '@shared/metaproject-address';
import { accountId, parseMetaprojectOrigin } from '@shared/metaproject-contract';

it('never loads a legacy keyring password merely because settings contain a username', () => {
  const read = vi.fn();
  const account = new RememberedAccount({ read: () => undefined, write: vi.fn(), legacyUsername: () => 'legacy' }, {
    getPassword: read, setPassword: vi.fn(), deletePassword: vi.fn(),
  }, false);
  const origin = parseMetaprojectOrigin('https://example.test', false);
  if (!origin) throw new Error('invalid fixture origin');
  expect(account.current(origin)).toBeNull();
  expect(read).not.toHaveBeenCalled();
});

const origin = parseMetaprojectOrigin('https://example.test', false);
if (!origin) throw new Error('invalid fixture origin');
const former = { grantId: 'a7e66190-1d27-4e5c-80c0-c13080a3a9be', origin, actorId: 3 };

it.each([true, false])('distinguishes secure revocation from dual failure (delete succeeds: %s)', async removed => {
  const keyring = { getPassword: vi.fn(async () => 'record'), setPassword: vi.fn(), deletePassword: vi.fn(async () => removed) };
  const write = vi.fn(() => { throw new Error('store unavailable'); });
  const account = new RememberedAccount({ read: () => former, write, legacyUsername: () => '' }, keyring, false);
  await expect(account.forget()).resolves.toEqual(removed ? { committed: false } : { committed: false, warning: 'forget-incomplete' });
  expect(keyring.deletePassword).toHaveBeenCalledWith('metaIDE.metaproject.web.v1', former.grantId);
});

it('does not report remembered when saving the secure slot fails', async () => {
  const keyring = { getPassword: vi.fn(), setPassword: vi.fn(async () => { throw new Error('keyring unavailable'); }), deletePassword: vi.fn(async () => true) };
  const write = vi.fn();
  const account = new RememberedAccount({ read: () => null, write, legacyUsername: () => '' }, keyring, false);
  await expect(account.save(origin, accountId.parse(3), { username: 'demo', password: 'test' }, () => true)).resolves.toEqual({ remembered: false, warning: 'not-remembered' });
  expect(write).not.toHaveBeenCalled();
  expect(keyring.deletePassword).toHaveBeenCalledOnce();
});

it('bounds the wait for secure deletion and distinguishes a committed tombstone', async () => {
  vi.useFakeTimers();
  try {
    const write = vi.fn();
    const keyring = { getPassword: vi.fn(), setPassword: vi.fn(), deletePassword: vi.fn(() => new Promise<boolean>(() => undefined)) };
    const account = new RememberedAccount({ read: () => former, write, legacyUsername: () => '' }, keyring, false);
    const pending = account.forget();
    expect(write).toHaveBeenCalledWith(null, undefined);
    await vi.advanceTimersByTimeAsync(10_000);
    await expect(pending).resolves.toEqual({ committed: true, warning: 'keychain-not-cleared' });
  } finally { vi.useRealTimers(); }
});

it('does not authorize an expired secure write, and removes only its unique slot when it lands', async () => {
  vi.useFakeTimers();
  try {
    let complete = (): void => { throw new Error('not started'); };
    const keyring = { getPassword: vi.fn(), setPassword: vi.fn<MetaprojectKeyring['setPassword']>(() => new Promise<void>(resolve => { complete = resolve; })), deletePassword: vi.fn(async () => true) };
    const write = vi.fn();
    const account = new RememberedAccount({ read: () => former, write, legacyUsername: () => '' }, keyring, false);
    const pending = account.save(origin, accountId.parse(3), { username: 'demo', password: 'test' }, () => true);
    await vi.advanceTimersByTimeAsync(10_000);
    await expect(pending).resolves.toEqual({ remembered: false, warning: 'not-remembered' });
    const slot = keyring.setPassword.mock.calls[0]?.[1];
    expect(slot).toEqual(expect.any(String));
    expect(slot).not.toBe(former.grantId);
    expect(write).not.toHaveBeenCalled();
    complete();
    await vi.advanceTimersByTimeAsync(0);
    expect(keyring.deletePassword).toHaveBeenCalledOnce();
    expect(keyring.deletePassword).toHaveBeenCalledWith('metaIDE.metaproject.web.v1', slot);
    expect(write).not.toHaveBeenCalled();
  } finally { vi.useRealTimers(); }
});

const grantId = 'a7e66190-1d27-4e5c-80c0-c13080a3a9be';
const entered = { username: 'nora@example.test', password: 'fixture-only' };
/** The password as it lies in the keychain for one address, read with a grant for another. */
async function read(storedFor: string, grantFor: string) {
  const at = parseMetaprojectOrigin(grantFor, false);
  if (!at) throw new Error('invalid fixture origin');
  const grant = { grantId, origin: at, actorId: accountId.parse(3) };
  const secret = encodeStoredSecret(JSON.stringify({ ...grant, origin: storedFor, ...entered }));
  const keyring = { getPassword: vi.fn(async () => secret), setPassword: vi.fn(), deletePassword: vi.fn() };
  return new RememberedAccount({ read: () => grant, write: vi.fn(), legacyUsername: () => '' }, keyring, false).credentials(grant);
}

it.each(EARLIER_METAPROJECT_ADDRESSES)('takes the password saved for %s along to the new address of the same company', async earlier => {
  await expect(read(earlier, METAPROJECT_ADDRESS)).resolves.toEqual(entered);
});

it.each([
  ['https://example.test', METAPROJECT_ADDRESS],
  [METAPROJECT_ADDRESS, 'https://projects.metalogix.solutions'],
  ['https://projects.metalogix.solutions', 'https://pm.metalogix.solutions'],
  ['https://projects.metalogix.solutions', 'https://example.test'],
  ['https://demo.metalogix.solutions', METAPROJECT_ADDRESS],
])('never hands the password saved for %s to %s', async (storedFor, grantFor) => {
  await expect(read(storedFor, grantFor)).resolves.toBeNull();
});
