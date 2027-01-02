#!/usr/bin/env node
/**
 * Prepares a release: raises the version in package.json, commits that and tags it. Pushing the tag
 * makes .github/workflows/release.yml build the installers and publish them, so that stays with you.
 *
 * Usage: pnpm release patch | minor | major | 1.2.3
 */
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const VERSION = /^(\d+)\.(\d+)\.(\d+)$/;

/** @param {string} current @param {string} step @returns {string} */
export function nextVersion(current, step) {
  const now = VERSION.exec(current)?.slice(1).map(Number);
  if (!now) throw new Error(`package.json has no plain version: ${current}`);
  const [major, minor, patch] = now;
  if (step === 'major') return `${major + 1}.0.0`;
  if (step === 'minor') return `${major}.${minor + 1}.0`;
  if (step === 'patch') return `${major}.${minor}.${patch + 1}`;
  const wanted = VERSION.exec(step)?.slice(1).map(Number);
  if (!wanted) throw new Error('Say patch, minor, major or a version like 1.2.3.');
  // Installed copies only take a higher version.
  const first = wanted.findIndex((part, at) => part !== now[at]);
  if (first < 0 || wanted[first] < now[first]) throw new Error(`${step} is not newer than ${current}.`);
  return step;
}

/** Changes the one line, so that the rest of the file stays as it is. @param {string} text @param {string} version */
export function withVersion(text, version) {
  const line = /^( {2}"version": ")[^"]+(",?)$/m;
  if (!line.test(text)) throw new Error('package.json has no version line');
  return text.replace(line, `$1${version}$2`);
}

function main() {
  const git = (/** @type {string[]} */ ...args) => execFileSync('git', args, { encoding: 'utf8' }).trim();
  const file = resolve(import.meta.dirname, '../package.json');
  const text = readFileSync(file, 'utf8');
  const version = nextVersion(JSON.parse(text).version, process.argv[2] ?? '');
  const branch = git('branch', '--show-current');
  if (branch !== 'main') throw new Error(`A release is made from main, and this is ${branch || 'no branch'}.`);
  if (git('status', '--porcelain')) throw new Error('Commit or put away your changes first.');
  if (git('tag', '--list', `v${version}`)) throw new Error(`v${version} exists already.`);
  writeFileSync(file, withVersion(text, version));
  git('commit', '--quiet', '-m', `chore(release): ${version}`, '--', 'package.json');
  git('tag', '--annotate', `v${version}`, '-m', `MetaLogix IDE ${version}`);
  console.log(`Version ${version} is committed and tagged. To build and publish it:\n\n  git push origin main v${version}\n`);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  try { main(); } catch (error) { console.error(error instanceof Error ? error.message : error); process.exit(1); }
}
