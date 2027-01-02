import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { nextVersion, withVersion } from '../../../scripts/release.mjs';

const root = resolve(import.meta.dirname, '../../..');
const { build, description, homepage } = JSON.parse(readFileSync(resolve(root, 'package.json'), 'utf8'));

describe('the version of a release', () => {
  it.each([['patch', '0.3.7'], ['minor', '0.4.0'], ['major', '1.0.0'], ['0.10.0', '0.10.0']])('%s after 0.3.6 is %s', (step, next) => {
    expect(nextVersion('0.3.6', step)).toBe(next);
  });

  it.each(['', 'next', '0.3.6', '0.3.5', '0.2.9', 'v0.3.7', '0.3.7-beta'])('refuses "%s" after 0.3.6', (step) => {
    expect(() => nextVersion('0.3.6', step)).toThrow();
  });

  it('changes nothing but the version', () => {
    const text = '{\n  "name": "x",\n  "version": "0.3.6",\n  "build": { "version": "1" }\n}\n';
    expect(withVersion(text, '0.3.7')).toBe(text.replace('0.3.6', '0.3.7'));
  });
});

// GitHub turns a space in a file name into a dot. The updater would then look for a file that isn't there.
it('names every installer without a space, and each one differently', () => {
  const names = [build.mac, build.win, build.portable, build.linux].map((target) => target.artifactName);
  for (const name of names) expect(name).toMatch(/^MetaLogix-IDE-\$\{version\}-\$\{arch\}[a-z-]*\.\$\{ext\}$/);
  expect(build.win.artifactName).not.toBe(build.portable.artifactName);
});

// A .deb names who looks after it. Without that the build for Linux stops, and with it the release.
it('says what the Linux package needs to know', () => {
  expect(build.linux.maintainer).toMatch(/^[^<>]+ <[^\s@<>]+@[^\s@<>]+>$/);
  expect(homepage).toBe(`https://github.com/${build.publish.owner}/${build.publish.repo}`);
  expect(description).toBeTruthy();
});

it('publishes where the IDE looks', () => {
  const contract = readFileSync(resolve(root, 'src/shared/updates-contract.ts'), 'utf8');
  expect(contract).toContain(`https://github.com/${build.publish.owner}/${build.publish.repo}/releases`);
});
