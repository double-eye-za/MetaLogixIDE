/** IPC handlers for new versions of the IDE. */
import { app, shell } from 'electron';
import type { Handler } from '@main/ipc/register';
import { RELEASES_URL, type UpdateState } from '@shared/updates-contract';

type UpdateChannel = 'updates:get' | 'updates:check' | 'updates:download' | 'updates:install' | 'updates:open-page';

const off = (): UpdateState => ({ phase: 'off', current: app.getVersion(), next: null, percent: 0, installs: false });

export const updateHandlers: { [C in UpdateChannel]: Handler<C> } = {
  'updates:get': async (s) => s.updates?.get() ?? off(),
  'updates:check': async (s) => s.updates?.check() ?? off(),
  'updates:download': async (s) => s.updates?.download() ?? off(),
  'updates:install': async (s, req) => s.updates?.install(req?.confirmed === true) ?? { ok: false, liveShells: 0 },
  'updates:open-page': async (s) => {
    const next = s.updates?.get().next;
    // The version comes from a file on the network. Only a plain number becomes part of an address.
    await shell.openExternal(next && /^\d+\.\d+\.\d+$/.test(next) ? `${RELEASES_URL}/tag/v${next}` : `${RELEASES_URL}/latest`);
    return { ok: true };
  },
};
