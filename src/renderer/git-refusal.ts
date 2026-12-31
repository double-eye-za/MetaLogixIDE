/** Puts what git says when it does not create a branch into plain words. What is not known here is quoted. */
const refusals: ReadonlyArray<readonly [RegExp, (part: string) => string]> = [
  [/a branch named '.+' already exists/, () => 'There is already a branch with this name. Choose another name.'],
  // Git keeps branches like files, so `feat` and `feat/x` cannot both exist.
  [/'refs\/heads\/([^']+)' exists; cannot create/, (branch) => `The branch “${branch}” is in the way of this name. Choose another type or name.`],
  [/'.+' already exists/, () => 'This folder already exists and is not empty. Choose another folder.'],
  [/filename too long/i, () => 'Some file names get too long for Windows in this folder. Choose a shorter branch name or folder.'],
  [/permission denied/i, () => 'Git may not write to this folder. Choose another folder.'],
];

export function gitRefusal(message: string): string {
  for (const [pattern, words] of refusals) {
    const match = pattern.exec(message);
    if (match) return words(match[1] ?? '');
  }
  return `Git did not create the branch. It said: ${message}`;
}
