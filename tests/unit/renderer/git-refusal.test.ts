import { expect, it } from 'vitest';
import { gitRefusal } from '@renderer/git-refusal';

it.each([
  ["a branch named 'feat/bil-7' already exists", 'There is already a branch with this name. Choose another name.'],
  ["'C:\\work\\.worktrees\\feat-bil-7' already exists", 'This folder already exists and is not empty. Choose another folder.'],
  ["cannot lock ref 'refs/heads/feat/bil-7': 'refs/heads/feat' exists; cannot create 'refs/heads/feat/bil-7'", 'The branch “feat” is in the way of this name. Choose another type or name.'],
  ["cannot lock ref 'refs/heads/feat': 'refs/heads/feat/bil-7' exists; cannot create 'refs/heads/feat'", 'The branch “feat/bil-7” is in the way of this name. Choose another type or name.'],
  ["could not create leading directories of 'x': Permission denied", 'Git may not write to this folder. Choose another folder.'],
  ["unable to create file a/b: Filename too long", 'Some file names get too long for Windows in this folder. Choose a shorter branch name or folder.'],
  ['something new', 'Git did not create the branch. It said: something new'],
])('puts %j in plain words', (message, words) => {
  expect(gitRefusal(message)).toBe(words);
});
