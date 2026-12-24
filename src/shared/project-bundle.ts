import { promisify } from 'node:util';
import { gzip as gzipCb, gunzip as gunzipCb } from 'node:zlib';
import type { ProjectConfig } from './types';

const gzip = promisify(gzipCb);
const gunzip = promisify(gunzipCb);

export const BUNDLE_FORMAT = 'metaide-project-bundle' as const;
export const BUNDLE_VERSION = 1 as const;

/** How much of a project to carry over. */
export type BundleMode = 'minimal' | 'state' | 'full';

export interface BundleGitRemote {
  url: string;
  head?: string | null;
}

export interface BundleFile {
  /** Repo-relative path, always under `.metaide/`. */
  relPath: string;
  /** base64-encoded file bytes. */
  contentBase64: string;
}

export interface BundleOrigin {
  hostname?: string;
  platform?: string;
  exportedBy?: string;
}

export interface ProjectBundle {
  format: typeof BUNDLE_FORMAT;
  version: typeof BUNDLE_VERSION;
  createdAt: string;
  mode: BundleMode;
  name: string;
  config: ProjectConfig;
  gitRemote: BundleGitRemote | null;
  metaideFiles: BundleFile[];
  /** `git diff` output of uncommitted changes for mode: 'full'. */
  uncommittedPatch: string | null;
  origin?: BundleOrigin;
}

export async function encodeBundle(b: ProjectBundle): Promise<Buffer> {
  const json = JSON.stringify(b);
  return gzip(Buffer.from(json, 'utf8'));
}

export async function decodeBundle(buf: Buffer): Promise<ProjectBundle> {
  let json: Buffer;
  try {
    json = await gunzip(buf);
  } catch (e) {
    throw new Error(`not a gzipped metaIDE bundle: ${(e as Error).message}`);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(json.toString('utf8'));
  } catch (e) {
    throw new Error(`bundle is not valid JSON: ${(e as Error).message}`);
  }
  const p = parsed as Partial<ProjectBundle>;
  if (p.format !== BUNDLE_FORMAT) {
    throw new Error(`bundle format mismatch: ${String(p.format)} (expected ${BUNDLE_FORMAT})`);
  }
  if (p.version !== BUNDLE_VERSION) {
    throw new Error(`unsupported bundle version: ${String(p.version)} (this build understands ${BUNDLE_VERSION})`);
  }
  return parsed as ProjectBundle;
}

export function isBundleBuffer(buf: Buffer): boolean {
  return buf.length >= 3 && buf[0] === 0x1f && buf[1] === 0x8b && buf[2] === 0x08;
}

const SECRET_ENV_PATTERN = /(KEY|TOKEN|SECRET|PASSWORD|PASSWD|API[_-]?KEY|CREDENTIALS?)/i;

/**
 * Strip host-local pointers (metaproject link, absolute cwd override) and
 * anything that smells like a secret from `env`. The result is safe to
 * replicate onto another machine without leaking credentials.
 */
export function sanitizeConfigForBundle(config: ProjectConfig): ProjectConfig {
  const out: ProjectConfig = { ...config };
  if (out.cwdOverride && /^[/\\]/.test(out.cwdOverride)) out.cwdOverride = null;
  delete out.linkedMetaprojectProjectId;
  if (out.env) {
    const filtered: Record<string, string> = {};
    for (const [k, v] of Object.entries(out.env)) {
      if (!SECRET_ENV_PATTERN.test(k)) filtered[k] = v;
    }
    out.env = filtered;
  }
  return out;
}
