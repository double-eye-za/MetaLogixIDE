/**
 * Theme stays per machine (spec settings-tabs-themes AC27): no P2P method, frame or remote shell bridge
 * payload names a theme, palette, accent or colour field, so a host's look can never reach a viewer and a
 * viewer's remote terminals always paint the viewer's own family. Zod schemas are walked through their
 * JSON Schema form; the bridge's TypeScript-only shapes are scanned from source.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { Frame, RpcMethods } from '@shared/p2p-contract';
import { WorkspaceMethods } from '@shared/p2p-workspace-contract';

const FORBIDDEN = /theme|palette|accent|colou?r|appearance/i;

/** Every object property name anywhere in a JSON Schema document. */
function propertyNames(node: unknown, out: string[] = []): string[] {
  if (Array.isArray(node)) node.forEach((n) => propertyNames(n, out));
  else if (node && typeof node === 'object') {
    for (const [key, value] of Object.entries(node)) {
      if (key === 'properties' && value && typeof value === 'object') out.push(...Object.keys(value));
      propertyNames(value, out);
    }
  }
  return out;
}

const keysOf = (schema: z.ZodType): string[] => propertyNames(z.toJSONSchema(schema, { unrepresentable: 'any', io: 'input' }));

const METHODS = Object.entries({ ...RpcMethods, ...WorkspaceMethods }) as [string, { params: z.ZodType; result: z.ZodType }][];

describe('P2P carries no theme field (AC27)', () => {
  it('has methods and frames to check', () => {
    expect(METHODS.length).toBeGreaterThan(10);
    expect(keysOf(Frame).length).toBeGreaterThan(3);
    expect(keysOf(RpcMethods['shells.list'].params)).toContain('projectId');
    expect(FORBIDDEN.test('accentColour')).toBe(true);
  });

  it('names no method after a theme, palette or accent', () => {
    expect(METHODS.map(([name]) => name).filter((n) => FORBIDDEN.test(n))).toEqual([]);
  });

  it.each(METHODS)('%s params and result carry no theme, palette or accent field', (_, { params, result }) => {
    expect([...keysOf(params), ...keysOf(result)].filter((k) => FORBIDDEN.test(k))).toEqual([]);
  });

  it('the frame envelope carries no theme, palette or accent field', () => {
    expect(keysOf(Frame).filter((k) => FORBIDDEN.test(k))).toEqual([]);
  });

  it('the remote shell bridge handle and its event payload declare no theme, palette or accent member', () => {
    const src = readFileSync(resolve(__dirname, '../../../src/renderer/p2p/remoteShellBridge.ts'), 'utf8');
    const members = [...src.matchAll(/^\s+(?:readonly\s+)?([A-Za-z_$][\w$]*)\??\s*[:(]/gm)].map((m) => m[1] as string);
    expect(members.length).toBeGreaterThan(3);
    expect(members.filter((m) => FORBIDDEN.test(m))).toEqual([]);
  });
});
