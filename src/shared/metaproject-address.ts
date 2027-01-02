/** Where MetaProject of Metalogix Solutions lives, and where it lived before. */

export const METAPROJECT_ADDRESS = 'https://metaproject.co.za';

/**
 * Since 2 January 2027 these only forward to the address above. Installed copies and folders still
 * name them, and the earlier server may come back under them for a while, so they stay known.
 */
export const EARLIER_METAPROJECT_ADDRESSES: readonly string[] = [
  'https://projects.metalogix.solutions',
  'https://project.metalogix.solutions',
  'https://pm.metalogix.solutions',
];

const numbered = (address: string): boolean => address === METAPROJECT_ADDRESS || EARLIER_METAPROJECT_ADDRESSES.includes(address);

/**
 * Whether a link that names one of these addresses means the same project at another. The numbers
 * are the same at all of them, also if the earlier server is back. Only the new one knows text ids.
 */
export function leadsTo(link: { readonly origin: string; readonly id: number | string }, address: string): boolean {
  return numbered(link.origin) && numbered(address) && (typeof link.id === 'number' || address === METAPROJECT_ADDRESS);
}
