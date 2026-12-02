/**
 * The frozen v1–v4 chat blocks: pinned to the text each commit's writer produced, and recognised as
 * removable on both paths that writer took (a fresh file and an append to an existing one).
 */
import { describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import { LEGACY_BLOCKS } from '@main/agent-bus/legacy-blocks';
import { classifyLegacyBlock, stripLegacyBlock } from '@main/agent-bus/legacy-block';

const FINGERPRINTS: Record<number, { commit: string; sha256: string; length: number }> = {
  1: { commit: 'fa263ee', sha256: '92469fc99bd3b8f7396d51267f2589fa4831a47326297ed2872567ad05779f3a', length: 328 },
  2: { commit: 'f31830f', sha256: '04f20df697ccf2a968648561843e781cb1ef96791268f0e8499b89e7569444cd', length: 1546 },
  3: { commit: 'e6e1616', sha256: '22e4a47d955991273bae99b8442d30025153d0b88198b2ecfbaaf7cdc4bb4133', length: 2766 },
  4: { commit: '74618db', sha256: 'bfcea9dfb270a20f35c5d96e7338860180612c0041b8efb0dfd3acf732857de3', length: 3744 },
};

const USER_TEXT = '# My project\n\nRun `pnpm test` before pushing — always.\n';

/** The historical writer's fresh-file path: `STANZA.trimStart()`. */
const freshFile = (block: string): string => block;
/** The historical writer's append path: `text + (endsWith('\n') ? '' : '\n') + STANZA`. */
const appended = (text: string, block: string): string => text + (text.endsWith('\n') ? '' : '\n') + '\n' + block;

describe('LEGACY_BLOCKS', () => {
  it('holds exactly v1 to v4, in order, each tied to the commit that wrote it', () => {
    expect(LEGACY_BLOCKS.map((b) => [b.version, b.commit])).toEqual([[1, 'fa263ee'], [2, 'f31830f'], [3, 'e6e1616'], [4, '74618db']]);
  });

  it.each([1, 2, 3, 4])('v%i is byte-identical to the evaluated STANZA of its commit', (version) => {
    const block = LEGACY_BLOCKS.find((b) => b.version === version)!;
    const pin = FINGERPRINTS[version]!;
    expect(block.commit).toBe(pin.commit);
    expect(block.text.length).toBe(pin.length);
    expect(createHash('sha256').update(block.text).digest('hex')).toBe(pin.sha256);
  });

  it.each([1, 2, 3, 4])('v%i starts with its own marker line, ends with a newline and is plain LF text', (version) => {
    const { text } = LEGACY_BLOCKS.find((b) => b.version === version)!;
    expect(text.startsWith(`# metaide-chat-bus@v${version}\n`)).toBe(true);
    expect(text.endsWith('\n')).toBe(true);
    expect(text).not.toMatch(/\r|�/);
  });
});

describe.each([1, 2, 3, 4])('a file written by the v%i writer', (version) => {
  const block = (): string => LEGACY_BLOCKS.find((b) => b.version === version)!.text;

  it('fresh-file path: the whole file is the block and removal leaves an empty file', () => {
    const file = Buffer.from(freshFile(block()));
    expect(classifyLegacyBlock(file)).toEqual({ kind: 'removable', versions: [version], prefixBytes: 0 });
    expect(stripLegacyBlock(file)).toEqual(Buffer.alloc(0));
  });

  it('append path: the user text before the block survives byte for byte', () => {
    const file = Buffer.from(appended(USER_TEXT, block()));
    const prefix = Buffer.from(USER_TEXT + '\n');
    expect(classifyLegacyBlock(file)).toEqual({ kind: 'removable', versions: [version], prefixBytes: prefix.length });
    expect(stripLegacyBlock(file)?.equals(prefix)).toBe(true);
  });

  it('append path without a trailing newline in the user text', () => {
    const file = Buffer.from(appended('no newline at end', block()));
    expect(stripLegacyBlock(file)?.toString('utf8')).toBe('no newline at end\n\n');
  });
});

describe('the v2 writer appending after a v1 block (it had no upgrade path)', () => {
  it('removes both stacked blocks', () => {
    const [v1, v2] = LEGACY_BLOCKS;
    const file = Buffer.from(appended(appended(USER_TEXT, v1!.text), v2!.text));
    expect(classifyLegacyBlock(file)).toMatchObject({ kind: 'removable', versions: [1, 2] });
    expect(stripLegacyBlock(file)?.toString('utf8')).toBe(USER_TEXT + '\n');
  });

  it('does not accept the two blocks in the other order', () => {
    const [v1, v2] = LEGACY_BLOCKS;
    expect(classifyLegacyBlock(Buffer.from(appended(appended(USER_TEXT, v2!.text), v1!.text)))).toEqual({ kind: 'edited' });
  });
});
