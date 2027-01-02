import { copyFileSync, mkdtempSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import type { Database } from 'better-sqlite3';
import { openDb } from '@main/db/connection';
import { runMigrations } from '@main/db/migrator';
import { SettingsRepo } from '@main/repos/settings-repo';
import { EARLIER_METAPROJECT_ADDRESSES, METAPROJECT_ADDRESS } from '@shared/metaproject-address';

const migrations = resolve(__dirname, '../../../../migrations');
const grantKey = 'metaproject_restore_grant_v1';
const addressKey = 'metaproject_base_url';
const grantId = '0856d88e-bbed-4f3e-8157-b9d3a4b34eea';
let db: Database;

/** A profile as the last release left it: every migration but the one for the new address. */
beforeEach(() => {
  const earlier = mkdtempSync(join(tmpdir(), 'address-'));
  for (const file of readdirSync(migrations)) {
    if (parseInt(file, 10) < 7) copyFileSync(join(migrations, file), join(earlier, file));
  }
  db = openDb(':memory:');
  runMigrations(db, earlier);
});
afterEach(() => { db.close(); });

const store = (key: string, raw: string) => db.prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)').run(key, raw);
const raw = (key: string) => (db.prepare('SELECT value FROM settings WHERE key = ?').get(key) as { value: string } | undefined)?.value;
const grant = (origin: string) => ({ grantId, origin, actorId: 3 });
function update(): SettingsRepo {
  runMigrations(db, migrations);
  const settings = new SettingsRepo(db);
  settings.seedDefaults();
  return settings;
}

it.each(EARLIER_METAPROJECT_ADDRESSES.flatMap(address => [address, `${address}/`]))('brings an installation with %s to the new address, its remembered sign-in included', stored => {
  store(addressKey, JSON.stringify(stored));
  store(grantKey, JSON.stringify(grant(stored.replace(/\/$/, ''))));
  const settings = update();
  expect(settings.get(addressKey)).toBe(METAPROJECT_ADDRESS);
  expect(settings.readMetaprojectPrivate(grantKey)).toEqual(grant(METAPROJECT_ADDRESS));
});

it.each([
  'https://example.test', 'http://projects.metalogix.solutions', 'https://projects.metalogix.solutions:8443',
  'https://projects.metalogix.solutions.example.test', 'https://demo.metalogix.solutions', 'https://metalogix.solutions', METAPROJECT_ADDRESS,
])('leaves %s and what belongs to it alone', stored => {
  store(addressKey, JSON.stringify(stored));
  store(grantKey, JSON.stringify(grant(stored)));
  const settings = update();
  expect(settings.get(addressKey)).toBe(stored);
  expect(settings.readMetaprojectPrivate(grantKey)).toEqual(grant(stored));
});

it('does not bring back a remembered sign-in that did not count for the stored address', () => {
  const [stored = '', other = ''] = EARLIER_METAPROJECT_ADDRESSES;
  store(addressKey, JSON.stringify(stored));
  store(grantKey, JSON.stringify(grant(other)));
  const settings = update();
  expect(settings.get(addressKey)).toBe(METAPROJECT_ADDRESS);
  expect(settings.readMetaprojectPrivate(grantKey)).toEqual(grant(other));
});

it.each(['not JSON', 'null', '[]', '42', '{"origin":7}'])('starts with a remembered sign-in that reads %s', unreadable => {
  store(addressKey, JSON.stringify(EARLIER_METAPROJECT_ADDRESSES[0]));
  store(grantKey, unreadable);
  expect(update().get(addressKey)).toBe(METAPROJECT_ADDRESS);
  expect(raw(grantKey)).toBe(unreadable);
});

it('changes the address once, so an earlier one typed in later stays', () => {
  const [earlier = ''] = EARLIER_METAPROJECT_ADDRESSES;
  store(addressKey, JSON.stringify(earlier));
  update().set(addressKey, earlier);
  expect(update().get(addressKey)).toBe(earlier);
});

it('gives a new profile the new address', () => {
  expect(update().get(addressKey)).toBe(METAPROJECT_ADDRESS);
});
