/** Reads the one id a project or a link carries, a number or a text, and what people see of it. */
import type { MetaprojectOrigin, MetaprojectRemoteProject, RemoteLink, RemoteProjectRef } from './metaproject-contract';

export function assignmentLink(remote: RemoteProjectRef): RemoteLink {
  return typeof remote === 'number' ? { remoteId: remote } : { remoteUid: remote };
}

export function remoteRef(link: RemoteLink): RemoteProjectRef { return link.remoteId ?? link.remoteUid; }

export function projectRef(project: MetaprojectRemoteProject): RemoteProjectRef { return project.id ?? project.uid; }

/** People know a project by its number. A text id would only be noise, so it has nothing to show. */
export function projectNumber(remote: RemoteProjectRef): string | null { return typeof remote === 'number' ? `#${remote}` : null; }

/** The page of a ticket. Only the new server has one. */
export function ticketUrl(origin: MetaprojectOrigin, key: string): string { return `${origin}/ticket/${key}`; }

/** The page of a linked project in a browser. The new server forwards today's address too. */
export function remoteBoardUrl(link: RemoteLink & { readonly origin: MetaprojectOrigin }): string {
  return link.remoteId === undefined ? `${link.origin}/${link.remoteUid}/board` : `${link.origin}/projects/${link.remoteId}/kanban`;
}
