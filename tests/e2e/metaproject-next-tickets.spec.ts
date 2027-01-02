import { expect, test as base, type ElectronApplication, type Page } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import {
  attachedGuests,
  createBoardProfile,
  openProject,
  showServiceSettings,
  signIn,
  switchOrigin,
  YAML_ORIGINAL,
  type BoardProfile,
} from './helpers/metaproject-board';
import { REMOTE_ID, startMetaprojectFixture } from './helpers/metaproject-fixture';
import {
  boardText,
  NEXT_CREDENTIALS,
  PROJECT_UID,
  startNextFixture,
  type NextFixture,
} from './helpers/metaproject-next-fixture';

const test = base.extend<{ profile: BoardProfile }>({
  profile: async ({}, provide) => {
    const profile = await createBoardProfile();
    try {
      await provide(profile);
    } finally {
      await profile.cleanup();
    }
  },
});
test.use({ trace: 'off', video: 'off', screenshot: 'off' });

const BRANCH = 'feat/bil-7-due-date';

/** Git in the fixture's folder, untouched by the settings of whoever runs the tests. */
function gitIn(folder: string): (...args: string[]) => string {
  const nobody = ['-c', 'user.name=Nora', '-c', 'user.email=nora@example.test'];
  const none = join(folder, '.git', 'no-config');
  return (...args) =>
    execFileSync('git', [...nobody, ...args], {
      cwd: folder,
      encoding: 'utf8',
      env: { ...process.env, GIT_CONFIG_GLOBAL: none, GIT_CONFIG_SYSTEM: none },
    }).trim();
}

/** Signed in, in a linked repository that stands on the branch of a ticket. */
async function start(
  profile: BoardProfile,
  server: { origin: string },
  account = { credentials: NEXT_CREDENTIALS, project: PROJECT_UID, name: 'Nora' },
) {
  const git = gitIn(dirname(profile.yaml));
  await writeFile(
    profile.yaml,
    `${YAML_ORIGINAL}project_id: ${account.project}\r\nmetaproject_origin: ${server.origin}\r\n`,
  );
  git('init', '--quiet', '--initial-branch=main');
  git('add', '.');
  git('commit', '--quiet', '-m', 'Start');
  git('switch', '--quiet', '-c', BRANCH);
  const { app, win } = await profile.launch();
  await win
    .getByRole('dialog', { name: 'Sign in to Metaproject' })
    .getByRole('button', { name: 'Not now' })
    .click();
  const settings = await showServiceSettings(win);
  await switchOrigin(settings, server);
  await settings.getByRole('button', { name: 'Sign in to Metaproject' }).click();
  await signIn(win, account);
  await expect(settings.getByRole('status')).toHaveText(`Signed in as ${account.name}`);
  await settings.getByRole('button', { name: 'Close settings' }).click();
  await openProject(win);
  return { app, win, git };
}

const chip = (win: Page) => win.getByTestId('ticket-chip');

async function resize(app: ElectronApplication, width: number): Promise<void> {
  await app.evaluate(({ BrowserWindow }, to) => {
    const [window] = BrowserWindow.getAllWindows();
    window?.setMinimumSize(400, 400);
    window?.setContentSize(to, 860);
  }, width);
}

/** What of the status bar can be seen, and what of that stands on more than one line or beside the bar. */
const lookAtBar = (win: Page) =>
  win.getByTestId('status-bar').evaluate((bar) => {
    const frame = bar.getBoundingClientRect();
    const texts: string[] = [];
    const broken: string[] = [];
    const walker = document.createTreeWalker(bar, NodeFilter.SHOW_TEXT);
    while (walker.nextNode()) {
      const text = walker.currentNode.textContent ?? '';
      const range = document.createRange();
      range.selectNodeContents(walker.currentNode);
      const lines = [...range.getClientRects()].filter(({ width }) => width > 0);
      const seen = lines.filter(({ top, bottom }) => bottom > frame.top && top < frame.bottom);
      if (!seen.length) continue;
      texts.push(text);
      if (new Set(lines.map(({ top }) => Math.round(top))).size > 1) broken.push(text);
    }
    const cut = [...bar.querySelectorAll('span')]
      .filter(({ scrollWidth, clientWidth }) => scrollWidth > clientWidth)
      .filter((span) => getComputedStyle(span).textOverflow === 'ellipsis')
      .map(({ textContent }) => textContent);
    return { width: innerWidth, texts, broken, cut, fits: bar.scrollWidth <= bar.clientWidth };
  });
const comeBack = (win: Page) => win.evaluate(() => window.dispatchEvent(new Event('focus')));
const lookups = (server: NextFixture) =>
  server.asked.filter((entry) => entry.startsWith('GET /api/tickets?keys='));

test('the status bar follows the branch to its ticket, which opens in the IDE', async ({
  profile,
}) => {
  const server = await startNextFixture();
  try {
    const { app, win, git } = await start(profile, server);
    await expect(chip(win)).toContainText('BIL-7');
    await expect(chip(win)).toContainText('To do');
    await chip(win).click();
    const page = `${server.origin}/ticket/BIL-7`;
    await expect.poll(() => boardText(app, page)).toBe('Billing board Live');

    // The menu would be covered by the native view, so the view steps aside for it.
    await chip(win).click({ button: 'right' });
    await expect(win.getByRole('menuitem')).toHaveText([
      'Open in the IDE',
      'Open in the browser',
      'Move to In progress',
      'Copy number',
      'Copy link',
    ]);
    await expect.poll(() => attachedGuests(app)).toBe(0);
    await win.keyboard.press('Escape');
    await expect.poll(() => boardText(app, page)).toBe('Billing board Live');
    await win.getByRole('button', { name: 'Board', exact: true }).click();
    await expect.poll(() => attachedGuests(app)).toBe(0);

    const before = lookups(server).length;
    Object.assign(server.tickets.all[0] ?? {}, { column: { name: 'In review', kind: 'review' } });
    await comeBack(win);
    await expect(chip(win)).toContainText('In review');
    expect(lookups(server)).toHaveLength(before + 1);

    git('switch', '--quiet', '-c', 'fix/old-4');
    await expect(chip(win)).toContainText('BIL-9');
    git('switch', '--quiet', '-c', 'feat/sec-1-not-for-me');
    await expect(chip(win)).toHaveCount(0);
    await expect(win.getByRole('alert')).toHaveCount(0);
  } finally {
    await server.close();
  }
});

test('a narrow window keeps the status bar on one line and the number of the ticket in sight', async ({
  profile,
}) => {
  const server = await startNextFixture();
  try {
    const { app, win, git } = await start(profile, server);
    const branch = 'feat/bil-7-show-the-due-date-on-every-invoice-and-every-reminder';
    git('switch', '--quiet', '-c', branch);
    await comeBack(win);
    await expect(win.getByTestId('status-bar').getByTitle(branch)).toContainText(branch);
    await win.getByRole('button', { name: /^Branches/ }).click();
    await expect(win.getByRole('button', { name: 'From a ticket' })).toBeVisible();
    await expect(win.getByText('Channels')).toHaveCount(0);
    for (const width of [1400, 900, 640]) {
      await resize(app, width);
      await expect.poll(async () => (await lookAtBar(win)).width).toBe(width);
      const bar = await lookAtBar(win);
      expect(bar, `${width} px`).toMatchObject({ broken: [], fits: true });
      expect(bar.texts).toContain('BIL-7');
      expect(bar.cut).not.toContain('BIL-7');
      if (width === 900) expect(bar.cut).toContain(branch);
    }
  } finally {
    await server.close();
  }
});

test('two companies with the same letters stay apart in the list, the status bar and the board', async ({
  profile,
}) => {
  const server = await startNextFixture();
  try {
    const { app, win, git } = await start(profile, server);
    await win.getByRole('button', { name: /^Branches/ }).click();
    await win.getByRole('button', { name: 'From a ticket' }).click();
    const dialog = win.getByRole('dialog', { name: 'New branch from a ticket' });
    const here = dialog.getByRole('group', { name: 'This project' });
    await expect(here).toContainText('Number invoices without gaps');
    await expect(here).not.toContainText('Order new chains');
    const other = dialog.getByRole('group', { name: 'Other projects' }).getByRole('button');
    await expect(other.filter({ hasText: 'Order new chains' })).toContainText('Bicycles');
    await dialog.getByRole('button', { name: 'Cancel' }).click();

    git('switch', '--quiet', '-c', 'fix/bil-30-gaps');
    await expect(chip(win)).toContainText('Number invoices');
    await chip(win).click();
    const [mine] = server.tickets.all.filter(({ key }) => key === 'BIL-30');
    expect(mine?.address).toMatch(/^\/ticket\/[0-9a-f-]{36}$/);
    await expect
      .poll(() => boardText(app, `${server.origin}${mine?.address}`))
      .toBe('Billing board Live');
  } finally {
    await server.close();
  }
});

test('a branch starts from a ticket and leaves uncommitted changes where they are', async ({
  profile,
}) => {
  const server = await startNextFixture();
  try {
    const { win, git } = await start(profile, server);
    await writeFile(profile.notes, 'Not committed\n');
    await win.getByRole('button', { name: /^Branches/ }).click();
    const row = win.getByRole('listitem').filter({ hasText: BRANCH });
    await expect(row).toContainText('Show the due date on every invoice');
    expect(server.asked.filter((entry) => /[?&](?:key|mine)=/.test(entry))).toEqual([]);

    await win.getByRole('button', { name: 'From a ticket' }).click();
    const dialog = win.getByRole('dialog', { name: 'New branch from a ticket' });
    await expect(dialog.getByRole('group', { name: 'This project' })).toContainText('BIL-7');
    await expect(dialog.getByRole('group', { name: 'Other projects' })).toContainText('OPS-3');
    await dialog.getByRole('searchbox').fill('reminders');
    await expect(dialog.getByRole('group')).toHaveCount(1);
    await dialog.getByRole('button', { name: /BIL-20/ }).click();
    await expect(dialog).toContainText('Jonas has this ticket.');
    await expect(dialog).toContainText(`Starts from ${BRANCH}`);
    const name = dialog.getByLabel('Branch name');
    await expect(name).toHaveValue('feat/bil-20-send-reminders-on-mondays');
    await dialog.getByLabel('Type').selectOption('fix');
    await name.fill(BRANCH);
    await dialog.getByRole('button', { name: 'Create branch' }).click();
    await expect(dialog.getByRole('alert')).toContainText('already a branch with this name');
    expect(server.tickets.started).toEqual([]);

    await name.fill('fix/bil-20-reminders');
    await dialog.getByRole('button', { name: 'Create branch' }).click();
    await expect(dialog).toHaveCount(0);
    await expect(win).toHaveTitle(/fix-bil-20-reminders/);
    await expect(chip(win)).toContainText('BIL-20');
    await expect(chip(win)).toContainText('In progress');
    expect(server.tickets.started).toEqual(['BIL-20']);
    expect(git('branch', '--list', 'fix/bil-20-reminders')).toContain('fix/bil-20-reminders');
    expect(git('branch', '--show-current')).toBe(BRANCH);
    expect(git('status', '--porcelain')).toBe('M notes.txt');
  } finally {
    await server.close();
  }
});

test('the list moves a ticket to work, opens it, and leads back to the branch it already has', async ({
  profile,
}) => {
  const server = await startNextFixture();
  try {
    const { app, win, git } = await start(profile, server);
    git('branch', 'fix/bil-9-round-amounts');
    await win.getByRole('button', { name: /^Branches/ }).click();
    const row = win.getByRole('listitem').filter({ hasText: BRANCH });
    const line = row.getByRole('button', { name: /^Open ticket BIL-7/ });
    await expect(line).toContainText('To do');
    await line.focus();
    await win.keyboard.press('Shift+F10');
    await expect(win.getByRole('menuitem', { name: 'Open in the IDE' })).toBeFocused();
    await win.getByRole('menuitem', { name: 'Move to In progress' }).click();
    await expect(win.getByText('BIL-7 moved to In progress')).toBeVisible();
    await expect(line).toContainText('In progress');
    await expect(line).toBeFocused();
    await expect(chip(win)).toContainText('In progress');
    expect(server.tickets.started).toEqual(['BIL-7']);
    await win.keyboard.press('Enter');
    await expect
      .poll(() => boardText(app, `${server.origin}/ticket/BIL-7`))
      .toBe('Billing board Live');
    await win.getByRole('button', { name: 'Board', exact: true }).click();
    await expect.poll(() => attachedGuests(app)).toBe(0);

    await win.getByRole('button', { name: 'From a ticket' }).click();
    const dialog = win.getByRole('dialog', { name: 'New branch from a ticket' });
    await dialog.getByRole('button', { name: /BIL-7/ }).click();
    const existing = dialog.getByRole('group', { name: /already has a branch/ });
    await expect(existing).toContainText('Open here');
    await dialog.getByRole('button', { name: 'Choose another' }).click();
    await expect(dialog.getByRole('button', { name: /OPS-3/ })).not.toContainText('Has a branch');
    await dialog.getByRole('button', { name: /BIL-9/ }).click();
    await existing.getByRole('button', { name: 'Open fix/bil-9-round-amounts' }).click();
    await expect(dialog).toHaveCount(0);
    await expect(win).toHaveTitle(/fix-bil-9-round-amounts/);
    await expect(chip(win)).toContainText('BIL-9');
    expect(git('branch', '--list', '*bil-9*').split('\n')).toHaveLength(1);
    expect(server.tickets.started).toEqual(['BIL-7']);
  } finally {
    await server.close();
  }
});

test('the branch stays when the ticket may not be moved, and nobody is signed out', async ({
  profile,
}) => {
  const server = await startNextFixture();
  try {
    const { win, git } = await start(profile, server);
    server.tickets.seeOnly.add('ticket-ops-3');
    await win.getByRole('button', { name: /^Branches/ }).click();
    await win.getByRole('button', { name: 'From a ticket' }).click();
    const dialog = win.getByRole('dialog', { name: 'New branch from a ticket' });
    await dialog.getByRole('button', { name: /OPS-3/ }).click();
    await dialog.getByLabel('Open the folder as a project').uncheck();
    await dialog.getByRole('button', { name: 'Create branch' }).click();
    await expect(win.getByText('The branch is ready, but OPS-3 was not moved')).toBeVisible();
    await expect(win.getByText('you may not work on it')).toBeVisible();
    await expect(dialog).toHaveCount(0);
    const made = win.getByRole('listitem').filter({ hasText: 'feat/ops-3-renew-the-certificate' });
    await expect(made).toContainText('Renew the certificate');
    expect(git('branch', '--list', 'feat/ops-3*')).toContain('feat/ops-3-renew-the-certificate');
    await comeBack(win);
    await expect(chip(win)).toContainText('BIL-7');
    expect(server.state).toMatchObject({ signIns: 1, signOuts: 0 });
  } finally {
    await server.close();
  }
});

test('a server without tickets is asked once and shows none of this', async ({ profile }) => {
  const server = await startNextFixture({ tickets: false });
  try {
    const { win } = await start(profile, server);
    await win.getByRole('button', { name: /^Branches/ }).click();
    await expect(win.getByRole('listitem').filter({ hasText: BRANCH })).toBeVisible();
    await comeBack(win);
    await win.getByRole('button', { name: 'Refresh branches' }).click();
    await expect(win.getByRole('listitem').filter({ hasText: BRANCH })).toBeVisible();
    await expect(chip(win)).toHaveCount(0);
    await expect(win.getByRole('button', { name: 'From a ticket' })).toHaveCount(0);
    expect(server.asked.filter((entry) => entry.includes('/api/tickets'))).toEqual([
      `GET /api/tickets?keys=BIL-7&project=${PROJECT_UID}`,
    ]);
  } finally {
    await server.close();
  }
});

test('the earlier server shows none of this and is asked nothing new', async ({ profile }) => {
  const server = await startMetaprojectFixture('A');
  try {
    const { credentials } = server;
    const { win } = await start(profile, server, {
      credentials,
      project: String(REMOTE_ID),
      name: `${server.name} Member`,
    });
    await win.getByRole('button', { name: /^Branches/ }).click();
    await expect(win.getByRole('listitem').filter({ hasText: BRANCH })).toBeVisible();
    await comeBack(win);
    await win.getByRole('button', { name: 'Refresh branches' }).click();
    await expect(win.getByRole('listitem').filter({ hasText: BRANCH })).toBeVisible();
    await expect(chip(win)).toHaveCount(0);
    await expect(win.getByRole('button', { name: 'From a ticket' })).toHaveCount(0);
    expect(server.requests.filter(({ path }) => path.includes('ticket'))).toEqual([]);
  } finally {
    await server.close();
  }
});
