import { expect, test as base, type Page } from '@playwright/test';
import { readFile, writeFile } from 'node:fs/promises';
import {
  attachedGuests,
  createBoardProfile,
  guest,
  openProject,
  PROJECT,
  showServiceSettings,
  signIn,
  switchOrigin,
  YAML_ORIGINAL,
  type BoardProfile,
} from './helpers/metaproject-board';
import { REMOTE_ID, startMetaprojectFixture } from './helpers/metaproject-fixture';
import {
  boardText,
  CODE,
  CREATED_UID,
  NEXT_CREDENTIALS,
  pressInBoard,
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

const account = { credentials: NEXT_CREDENTIALS };
const dialog = (win: Page) => win.getByRole('dialog', { name: 'Sign in to Metaproject' });

/** metaIDE asks for a sign-in on its own at start, before it knows the fixture. */
async function useServer(win: Page, server: { origin: string }): Promise<void> {
  await dialog(win).getByRole('button', { name: 'Not now' }).click();
  const settings = await showServiceSettings(win);
  await switchOrigin(settings, server);
  await settings.getByRole('button', { name: 'Close settings' }).click();
}

const linkTo = (origin: string) =>
  `${YAML_ORIGINAL}project_id: ${REMOTE_ID}\r\nmetaproject_origin: ${origin}\r\n`;

function expectNoChat(server: NextFixture): void {
  expect(server.asked.filter((entry) => /socket\.io|chat|\/auth\/log/.test(entry))).toEqual([]);
}

test('an old link opens its new board after email, password and code, and the board signs out', async ({
  profile,
}) => {
  const server = await startNextFixture({ code: true });
  try {
    const link = linkTo(server.origin);
    await writeFile(profile.yaml, link);
    const { app, win } = await profile.launch();
    await useServer(win, server);
    await openProject(win);
    await win.getByRole('button', { name: 'Board', exact: true }).click();
    await signIn(win, account);
    const code = dialog(win).getByLabel('Code', { exact: true });
    await code.fill('000000');
    await dialog(win).getByRole('button', { name: 'Sign in', exact: true }).click();
    await expect(dialog(win).getByRole('alert')).toContainText('That code did not work');
    await code.fill(CODE);
    await dialog(win).getByRole('button', { name: 'Sign in', exact: true }).click();
    const board = `${server.origin}/bil/board`;
    await expect.poll(() => boardText(app, board)).toBe('Billing board Live');
    expect(await readFile(profile.yaml, 'utf8')).toBe(link);

    await pressInBoard(app, board, 'sign-out');
    await expect.poll(() => attachedGuests(app)).toBe(0);
    await expect(win.getByText('Signed out of Metaproject.').first()).toBeVisible();
    await expect.poll(() => server.state.signOuts).toBe(1);
    expect(await readFile(profile.yaml, 'utf8')).toBe(link);
    expectNoChat(server);
  } finally {
    await server.close();
  }
});

test('an ended session comes back quietly for a remembered account', async ({ profile }) => {
  const server = await startNextFixture();
  try {
    await writeFile(profile.yaml, linkTo(server.origin));
    const { app, win } = await profile.launch();
    await useServer(win, server);
    await openProject(win);
    await win.getByRole('button', { name: 'Board', exact: true }).click();
    await signIn(win, account, true);
    const board = `${server.origin}/bil/board`;
    await expect.poll(() => boardText(app, board)).toBe('Billing board Live');
    server.expire();
    await pressInBoard(app, board, 'refresh');
    await expect.poll(() => server.state.signIns).toBe(2);
    await expect.poll(() => boardText(app, board)).toBe('Billing board Live');
    expectNoChat(server);
  } finally {
    await server.close();
  }
});

test('a new project goes to the chosen company and the folder keeps its text id', async ({
  profile,
}) => {
  const server = await startNextFixture();
  try {
    const { app, win } = await profile.launch();
    await useServer(win, server);
    const settings = await showServiceSettings(win);
    await settings.getByRole('button', { name: 'Sign in to Metaproject' }).click();
    await signIn(win, account);
    await expect(settings.getByRole('status')).toHaveText('Signed in as Nora');
    await settings.getByRole('button', { name: 'Close settings' }).click();
    await openProject(win);
    const prompt = win.getByTestId('metaproject-bind-prompt');
    await prompt.getByRole('button', { name: 'Create new' }).click();
    const create = prompt.getByRole('button', { name: 'Create and link' });
    await expect(prompt.getByLabel('Company')).toBeVisible();
    await expect(create).toBeDisabled();
    await prompt.getByLabel('Company').selectOption({ label: 'South' });
    await create.click();
    await expect(prompt).toHaveCount(0);
    expect(server.created).toEqual([{ company: 'company-south', name: PROJECT }]);
    const yaml = await readFile(profile.yaml, 'utf8');
    expect(yaml).toContain(YAML_ORIGINAL);
    expect(yaml).toMatch(new RegExp(`^project_id: ${CREATED_UID}\\r?$`, 'm'));
    await win.getByRole('button', { name: 'Board', exact: true }).click();
    await expect.poll(() => boardText(app, `${server.origin}/new/board`)).toContain('Live');
    expectNoChat(server);
  } finally {
    await server.close();
  }
});

test('metaIDE notices that the new server took over at the same address and asks for the email', async ({
  profile,
}) => {
  const classic = await startMetaprojectFixture('A');
  let server: NextFixture | undefined;
  try {
    const link = linkTo(classic.origin);
    await writeFile(profile.yaml, link);
    const { app, win } = await profile.launch();
    await useServer(win, classic);
    await openProject(win);
    await win.getByRole('button', { name: 'Board', exact: true }).click();
    await signIn(win, classic, true);
    await expect.poll(() => guest(app, classic)).toMatchObject({ title: `${classic.name} Board` });

    await classic.close();
    server = await startNextFixture({ port: Number(new URL(classic.origin).port) });
    await expect(win.getByText('Sign in with your email address').first()).toBeVisible({
      timeout: 45_000,
    });
    await win.getByRole('button', { name: 'Sign in to Metaproject' }).first().click();
    await signIn(win, account, true);
    await expect.poll(() => boardText(app, `${classic.origin}/bil/board`)).toBe('Billing board Live');
    expect(await readFile(profile.yaml, 'utf8')).toBe(link);
    expect(server.state.signIns).toBe(1);
  } finally {
    await classic.close();
    await server?.close();
  }
});
