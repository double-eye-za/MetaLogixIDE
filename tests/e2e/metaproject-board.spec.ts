import { expect, test as base, type Page, type Locator } from '@playwright/test';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  assertAssignment,
  attachedGuests,
  chooseProject,
  createBoardProfile,
  guest,
  openAssignment,
  openBoard,
  openProject,
  showServiceSettings,
  signIn,
  switchOrigin,
  YAML_ORIGINAL,
  type BoardProfile,
} from './helpers/metaproject-board';
import {
  BOARD_ENTRY,
  CHANNEL_ID,
  CHAT_PATH,
  EDIT,
  LOGIN,
  LOGOUT,
  REMOTE_ID,
  startMetaprojectFixture,
  type MetaprojectFixture,
} from './helpers/metaproject-fixture';

const test = base.extend<{
  profile: BoardProfile;
  originA: MetaprojectFixture;
  originB: MetaprojectFixture;
}>({
  profile: async ({}, provide) => {
    const profile = await createBoardProfile();
    try {
      await provide(profile);
    } finally {
      await profile.cleanup();
    }
  },
  originA: async ({}, provide) => {
    const fixture = await startMetaprojectFixture('A');
    try {
      await provide(fixture);
    } finally {
      await fixture.close();
    }
  },
  originB: async ({}, provide) => {
    const fixture = await startMetaprojectFixture('B');
    try {
      await provide(fixture);
    } finally {
      await fixture.close();
    }
  },
});

test.use({ trace: 'off', video: 'off', screenshot: 'off' });
test.describe.configure({ mode: 'default', timeout: 55_000 });

async function configure(win: Page, fixture: MetaprojectFixture): Promise<Locator> {
  const settings = await showServiceSettings(win);
  await switchOrigin(settings, fixture);
  return settings;
}

async function saveInitialLink(
  win: Page,
  profile: BoardProfile,
  fixture: MetaprojectFixture,
  remember = false,
): Promise<void> {
  const settings = await configure(win, fixture);
  await settings.getByRole('button', { name: 'Close settings' }).click();
  await openProject(win);
  const assignment = await openAssignment(win);
  await expect(assignment.getByText('No Metaproject assignment for this folder.')).toBeVisible();
  await assignment.getByRole('button', { name: 'Sign in to Metaproject' }).click();
  await signIn(win, fixture, remember);
  await chooseProject(assignment);
  await assignment.getByRole('button', { name: 'Save assignment' }).click();
  await assertAssignment(assignment, profile, fixture);
}

async function openChat(win: Page): Promise<void> {
  await win.getByRole('button', { name: /^Chat(?: —|$)/ }).click();
}

test('one assignment sign-in opens the real Board, edits a card, drives Chat and logs out from the site', async ({
  profile,
  originA,
}) => {
  const built = await profile.launch();
  const { app, win } = built;
  await test.step('link the local project using the real picker and save the YAML', async () => {
    await saveInitialLink(win, profile, originA);
    expect(originA.state.logins).toBe(1);
  });

  await test.step('load and edit the same-origin Board in the attached native view', async () => {
    await openBoard(built, originA);
    expect(await guest(app, originA)).toMatchObject({ draft: 'Published', cardOpened: false });
    await guest(app, originA, 'draft');
    await expect
      .poll(() => guest(app, originA))
      .toMatchObject({ draft: 'Draft', cardOpened: true });
    expect(originA.state.edits).toBe(1);
    expect(originA.requests).toContainEqual({ path: EDIT, method: 'PUT', authenticated: true });
    await win.getByRole('button', { name: 'Return to workspace' }).click();
    await expect.poll(() => attachedGuests(app)).toBe(0);
    await expect(win.getByRole('button', { name: 'Board', exact: true })).toBeFocused();
  });

  await test.step('read Chat history and render a live message from the real direct Socket.IO connection', async () => {
    await openChat(win);
    await expect(win.getByText(`${originA.name} REST history`, { exact: true })).toBeVisible();
    expect(originA.requests).toContainEqual({
      path: CHAT_PATH,
      method: 'GET',
      authenticated: true,
    });
    await expect.poll(() => originA.joined).toContain(CHANNEL_ID);
    expect(originA.upgrades).toEqual([
      {
        actor: originA.actorId,
        exactOrigin: true,
        transport: 'websocket',
        eio: '4',
        cookieCount: 1,
      },
    ]);
    expect(originA.state.polls).toBe(0);
    originA.publishChat('Fixture Socket.IO update');
    await expect(win.getByText('Fixture Socket.IO update', { exact: true })).toBeVisible();
    expect(originA.state.logins).toBe(1);
  });

  await test.step('site logout detaches the guest and clears Chat without removing assignment', async () => {
    await openBoard(built, originA);
    expect(await guest(app, originA)).toMatchObject({ draft: 'Draft' });
    await guest(app, originA, 'logout');
    await expect.poll(() => attachedGuests(app)).toBe(0);
    const signInPrompt = win.getByRole('dialog', { name: 'Sign in to Metaproject' });
    await expect(win.getByText('Signed out of Metaproject.').first()).toBeVisible();
    await signInPrompt.getByRole('button', { name: 'Not now', exact: true }).click();
    await expect(win.getByText('Signed out of Metaproject.').first()).toBeVisible();
    await expect(win.getByText('Fixture Socket.IO update', { exact: true })).toHaveCount(0);
    await expect.poll(() => originA.state.sockets).toBe(0);
    await expect.poll(() => originA.state.logouts).toBe(1);
    expect(originA.requests).toContainEqual({ path: LOGOUT, method: 'GET', authenticated: true });
    expect(await readFile(profile.yaml, 'utf8')).toContain(`metaproject_origin: ${originA.origin}`);
    await win.getByRole('button', { name: 'Open in Browser', exact: true }).click();
    await expect
      .poll(() =>
        readFile(join(profile.userData, 'metaproject-fixture', 'opened.jsonl'), 'utf8').catch(
          () => '',
        ),
      )
      .toBe(`${JSON.stringify(originA.origin + BOARD_ENTRY)}\n`);
  });
});

test('Remember restores once on full quit; offline sign-out forgets and session-only does not restore', async ({
  profile,
  originA,
  originB,
}) => {
  let { app, win } = await profile.launch();
  let settings = await configure(win, originA);
  await settings.getByRole('button', { name: 'Sign in to Metaproject' }).click();
  await signIn(win, originA, true);
  await expect(settings.getByRole('status')).toHaveText(
    `Signed in as ${originA.name} Member · Remembered on this device`,
  );
  const firstPid = app.process().pid;
  await profile.close();
  ({ app, win } = await profile.launch());
  expect(app.process().pid).not.toBe(firstPid);
  settings = await showServiceSettings(win);
  await expect(settings.getByRole('status')).toHaveText(
    `Signed in as ${originA.name} Member · Remembered on this device`,
  );
  expect(originA.state.logins).toBe(2);
  await expect.poll(() => originA.upgrades.length).toBe(2);

  await originA.close();
  await settings.getByRole('button', { name: 'Sign out and forget' }).click();
  await expect(settings.getByRole('status')).toHaveText('Signed out of Metaproject.');
  await profile.close();
  ({ win } = await profile.launch());
  settings = await showServiceSettings(win);
  await expect(settings.getByRole('status')).toHaveText('Signed out of Metaproject.');
  await expect(settings.getByRole('button', { name: 'Retry remembered sign-in' })).toHaveCount(0);

  await switchOrigin(settings, originB);
  await settings.getByRole('button', { name: 'Sign in to Metaproject' }).click();
  await signIn(win, originB);
  await expect(settings.getByRole('status')).toHaveText(`Signed in as ${originB.name} Member`);
  await profile.close();
  ({ win } = await profile.launch());
  settings = await showServiceSettings(win);
  await expect(settings.getByRole('status')).toHaveText('Signed out of Metaproject.');
  expect(originB.state.logins).toBe(1);
  expect(
    originB.requests.filter((entry) => entry.path === LOGIN && entry.method === 'POST'),
  ).toHaveLength(1);
});

test('Escape closes what is open in the Board first and then leads back to the IDE', async ({ profile, originA }) => {
  const built = await profile.launch();
  const { app, win } = built;
  await saveInitialLink(win, profile, originA);
  await openBoard(built, originA);
  const inGuest = (script: string, press = false) =>
    app.evaluate(async ({ BrowserWindow, WebContentsView }, data): Promise<unknown> => {
      const view = BrowserWindow.getAllWindows().flatMap((window) => window.contentView.children)
        .find((child) => child instanceof WebContentsView && child.webContents.getURL().startsWith('http'));
      if (!(view instanceof WebContentsView)) throw new Error('no Board is attached');
      if (data.press) {
        view.webContents.focus();
        for (const type of ['keyDown', 'keyUp'] as const) {
          view.webContents.sendInputEvent({ type, keyCode: 'Escape' });
          await new Promise((resolve) => setTimeout(resolve, 150));
        }
      }
      return view.webContents.executeJavaScript(data.script);
    }, { script, press });
  expect(await inGuest('navigator.userAgent')).toMatch(/ MetaProjectInside\/1$/);
  await inGuest("document.body.insertAdjacentHTML('beforeend', '<dialog id=extra>Words</dialog>'); document.querySelector('#extra').showModal()");
  const back = win.getByRole('button', { name: 'Return to workspace' });
  await win.getByRole('button', { name: 'Open in Browser' }).focus();
  expect(await inGuest("document.querySelector('#extra').open", true)).toBe(false);
  await expect(back).not.toBeFocused();
  await inGuest('0', true);
  await expect(back).toBeFocused();
  await expect.poll(() => attachedGuests(app)).toBe(1);
});

test('same project number on a second origin does not rebase; login and Board redirects do not follow', async ({
  profile,
  originA,
  originB,
}) => {
  const built = await profile.launch();
  const { win } = built;
  await saveInitialLink(win, profile, originA, true);
  const original = await readFile(profile.yaml, 'utf8');
  await openBoard(built, originA);
  await win.getByRole('button', { name: 'Return to workspace' }).click();
  const control = await fetch(`${originB.origin}/landing`, { signal: AbortSignal.timeout(3_000) });
  expect(control.status).toBe(200);

  originA.state.redirects.board = `${originB.origin}/landing`;
  await win.getByRole('button', { name: 'Board', exact: true }).click();
  await expect(win.getByRole('button', { name: 'Retry Board' })).toBeVisible();
  expect(originB.requests).toEqual([{ path: '/landing', method: 'GET', authenticated: false }]);
  await win.getByRole('button', { name: 'Return to workspace' }).click();

  const settings = await showServiceSettings(win);
  await switchOrigin(settings, originB);
  expect(originB.state.logins).toBe(0);
  expect(originB.upgrades).toHaveLength(0);
  await settings.getByRole('button', { name: 'Sign in to Metaproject' }).click();
  await signIn(win, originB);
  await expect(settings.getByRole('status')).toHaveText(`Signed in as ${originB.name} Member`);
  await settings.getByRole('button', { name: 'Close settings' }).click();
  const assignment = await openAssignment(win);
  await expect(assignment.getByText(/Linked to another service: project #11/)).toBeVisible();
  expect(await readFile(profile.yaml, 'utf8')).toBe(original);
  expect(originB.requests.some((entry) => entry.path === BOARD_ENTRY)).toBe(false);
  await chooseProject(assignment);
  await expect(assignment.getByRole('option', { name: /Fixture B/ })).toBeAttached();

  const after = await showServiceSettings(win);
  await after.getByRole('button', { name: 'Sign out and forget' }).click();
  await expect(after.getByRole('button', { name: 'Sign in to Metaproject' })).toBeVisible();
  originB.state.redirects.login = `${originA.origin}/landing`;
  await after.getByRole('button', { name: 'Sign in to Metaproject' }).click();
  await signIn(win, originB);
  const prompt = win.getByRole('dialog', { name: 'Sign in to Metaproject' });
  await expect(prompt.getByRole('alert')).toContainText('unexpected response');
  expect(
    originB.requests.filter((entry) => entry.path === LOGIN && entry.method === 'POST'),
  ).toHaveLength(2);
  expect(originA.requests.some((entry) => entry.path === '/landing')).toBe(false);
});

test('an external YAML edit conflicts, and removing the assignment does not relink on restart', async ({
  profile,
  originA,
}) => {
  let { win } = await profile.launch();
  await saveInitialLink(win, profile, originA);
  const assignment = win.getByRole('region', { name: 'Metaproject assignment' });
  await chooseProject(assignment, 'Change assignment');
  const modified = (await readFile(profile.yaml, 'utf8')) + '# external update\r\n';
  await writeFile(profile.yaml, modified);
  await assignment.getByRole('button', { name: 'Save assignment' }).click();
  await expect(assignment.getByRole('alert')).toContainText('assignment changed on disk');
  expect(await readFile(profile.yaml, 'utf8')).toBe(modified);
  await assignment.getByRole('button', { name: 'Reload assignment' }).click();
  await assignment.getByRole('button', { name: 'Remove assignment' }).click();
  await assignment.getByRole('button', { name: 'Confirm removal' }).click();
  await expect(assignment.getByText('No Metaproject assignment for this folder.')).toBeVisible();
  expect(await readFile(profile.yaml, 'utf8')).toBe(`${YAML_ORIGINAL}# external update\r\n`);
  await profile.close();
  ({ win } = await profile.launch());
  await openProject(win);
  const reopened = await openAssignment(win);
  await expect(reopened.getByText('No Metaproject assignment for this folder.')).toBeVisible();
  expect(await readFile(profile.yaml, 'utf8')).toBe(`${YAML_ORIGINAL}# external update\r\n`);
});

test('returning from Board retains an unsaved editor buffer at the minimum verification viewport', async ({
  profile,
  originA,
}) => {
  const built = await profile.launch();
  const { app, win } = built;
  await saveInitialLink(win, profile, originA);
  // The fixture asks for 900 x 600. The system makes it no smaller than the window may be, and each counts its frame differently.
  const smallest = await app.evaluate(({ BrowserWindow }) => {
    const [window] = BrowserWindow.getAllWindows();
    return [window?.getSize(), window?.getMinimumSize()];
  });
  expect(smallest[0]).toEqual(smallest[1]);
  await win.getByRole('button', { name: 'Files', exact: true }).click();
  await win
    .getByTestId('file-entry')
    .filter({ hasText: /^notes\.txt$/ })
    .click();
  await win.getByTestId('file-edit-toggle').click();
  const editor = win.getByTestId('file-editor').getByRole('textbox');
  await expect(editor).toHaveValue('Original on disk\n');
  await editor.fill('Unsaved before opening Board');
  await expect(win.getByTestId('file-save')).toBeEnabled();
  await openBoard(built, originA);
  await expect(editor).toBeHidden();
  const returnButton = win.getByRole('button', { name: 'Return to workspace' });
  await expect(returnButton).toBeFocused();
  await returnButton.press('Enter');
  await expect.poll(() => attachedGuests(app)).toBe(0);
  await expect(editor).toBeVisible();
  await expect(editor).toHaveValue('Unsaved before opening Board');
  await expect(win.getByTestId('file-save')).toBeEnabled();
  expect(await readFile(profile.notes, 'utf8')).toBe('Original on disk\n');
});

test('service rejection during Board open signs a remembered account in once more and the Board opens again', async ({
  profile,
  originA,
}) => {
  const built = await profile.launch();
  const { app, win } = built;
  await saveInitialLink(win, profile, originA, true);
  await openBoard(built, originA);
  await win.getByRole('button', { name: 'Return to workspace' }).click();
  // Each sign-in fetches the form first. Only the second request carries the password.
  const signIns = () => originA.requests.filter((entry) => entry.path === LOGIN && entry.method === 'POST').length;
  expect(signIns()).toBe(1);
  originA.expire();
  await win.getByRole('button', { name: 'Board', exact: true }).click();
  await expect.poll(signIns).toBe(2);
  expect(originA.state.rejected).toBeGreaterThan(0);
  expect(originA.requests).toContainEqual({
    path: `/api/projects/${REMOTE_ID}`,
    method: 'GET',
    authenticated: false,
  });
  await expect.poll(() => attachedGuests(app)).toBe(1);
  // Once is enough: a second refusal right away would be a reason to ask the person.
  expect(signIns()).toBe(2);
  expect(await readFile(profile.yaml, 'utf8')).toContain(`metaproject_origin: ${originA.origin}`);
});

test('a YAML file with lists, inline collections and folded text can be assigned', async ({
  profile,
  originA,
}) => {
  // Shaped like real project files: sequences of flow mappings, [] / {} values,
  // folded block text, and a nested project_id that is not the board link.
  const rich = [
    '# Board mapping',
    'identifier: FIX',
    'board_description: >-',
    '  A fixture board that spans',
    '  two folded lines.',
    'epics:',
    '  - { id: 366, name: "E00 · Discovery & Blueprint" }   # RCO-1..37',
    '  - { id: 367, name: "E01 · Member Foundation" }',
    'claimable_states: [ready]',
    'repos: []',
    'environments: {}',
    'secondary_projects:',
    '  - project_id: 104',
    '    scope: >',
    '      Voice work that lives here.',
    'documents:',
    '  exclude:',
    '    - CLAUDE.md          # agent instructions',
    '    - "Docs/Notes: raw.md"',
    '',
  ].join('\n');
  await writeFile(profile.yaml, rich);
  const { win } = await profile.launch();
  const settings = await configure(win, originA);
  await settings.getByRole('button', { name: 'Close settings' }).click();
  await openProject(win);
  const assignment = await openAssignment(win);
  await expect(assignment.getByText('No Metaproject assignment for this folder.')).toBeVisible();
  await assignment.getByRole('button', { name: 'Sign in to Metaproject' }).click();
  await signIn(win, originA);
  await chooseProject(assignment);
  await assignment.getByRole('button', { name: 'Save assignment' }).click();
  await expect(
    assignment.getByText(`Assigned to project #${REMOTE_ID} at ${originA.origin}.`),
  ).toBeVisible();
  expect(await readFile(profile.yaml, 'utf8')).toBe(
    `${rich}project_id: ${REMOTE_ID}\nmetaproject_origin: ${originA.origin}\n`,
  );
});

test('rescanning a folder with an externally removed assignment retires its open Board', async ({
  profile,
  originA,
}) => {
  const built = await profile.launch();
  const { app, win } = built;
  await saveInitialLink(win, profile, originA);
  await openBoard(built, originA);
  expect(await attachedGuests(app)).toBe(1);
  await writeFile(profile.yaml, YAML_ORIGINAL);
  await win.evaluate(async () => {
    const bridge: unknown = Reflect.get(window, 'api');
    if (
      typeof bridge !== 'object' ||
      bridge === null ||
      !('invoke' in bridge) ||
      typeof bridge.invoke !== 'function'
    ) {
      throw new Error('IDE bridge is unavailable');
    }
    const result: unknown = await bridge.invoke('roots:list', undefined);
    if (
      typeof result !== 'object' ||
      result === null ||
      !('roots' in result) ||
      !Array.isArray(result.roots) ||
      result.roots.length !== 1
    ) {
      throw new Error('Expected one registered fixture root');
    }
    const root: unknown = result.roots[0];
    if (typeof root !== 'object' || root === null || !('id' in root) || typeof root.id !== 'number') {
      throw new Error('Expected a fixture root ID');
    }
    await bridge.invoke('roots:rescan', { id: root.id });
  });
  await expect.poll(() => attachedGuests(app)).toBe(0);
  expect(await readFile(profile.yaml, 'utf8')).toBe(YAML_ORIGINAL);
});

test('Chat keeps a refused draft and sends it only on the next explicit attempt', async ({
  profile,
  originA,
}) => {
  const { win } = await profile.launch();
  await saveInitialLink(win, profile, originA);
  await openChat(win);
  const text = 'One deliberate retry';
  const composer = win.getByPlaceholder(`Message #${originA.name} room — Enter to send`);
  const historyMessage = win.getByText(text, { exact: true }).and(win.locator(':not(textarea)'));
  await expect(composer).toBeEnabled();
  await expect.poll(() => originA.joined).toContain(CHANNEL_ID);
  const posts = () =>
    originA.requests.filter(({ path, method }) => path === CHAT_PATH && method === 'POST');
  originA.state.refuseChatSend = true;
  await composer.fill(text);
  await composer.press('Enter');
  await expect.poll(posts).toHaveLength(1);
  await expect(win.getByText(/could not send the message/i)).toBeVisible();
  await expect(composer).toHaveValue(text);
  await expect(historyMessage).toHaveCount(0);
  originA.state.refuseChatSend = false;
  await composer.press('Enter');
  await expect(composer).toHaveValue('');
  await expect(historyMessage).toBeVisible();
  expect(posts()).toEqual([
    { path: CHAT_PATH, method: 'POST', authenticated: true },
    { path: CHAT_PATH, method: 'POST', authenticated: true },
  ]);
});

test('global Chat can send once over the shared socket even with no accessible project', async ({
  profile,
  originA,
}) => {
  originA.state.globalOnly = true;
  const { win } = await profile.launch();
  const settings = await configure(win, originA);
  await settings.getByRole('button', { name: 'Sign in to Metaproject' }).click();
  await signIn(win, originA);
  await expect(settings.getByRole('button', { name: 'Sign out and forget' })).toBeVisible();
  await settings.getByRole('button', { name: 'Close settings' }).click();
  await openProject(win);
  await openChat(win);
  await expect.poll(() => originA.joined).toContain(CHANNEL_ID);
  const composer = win.getByPlaceholder(`Message #${originA.name} room — Enter to send`);
  const text = 'Global message without a project';
  await composer.fill(text);
  await composer.press('Enter');
  await expect(composer).toHaveValue('');
  await expect(win.getByText(text, { exact: true }).and(win.locator(':not(textarea)'))).toBeVisible();
  expect(originA.state.globalSubmissions).toBe(1);
  expect(originA.requests.some(({ path, method }) => path === CHAT_PATH && method === 'POST')).toBe(false);
});
