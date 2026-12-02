import { describe, expect, it } from 'vitest';
import { opencodeArgv, opencodeConfigFile, OPENCODE_CONFIG_ENV } from '@main/agent-bus/integrations/opencode-config';
import { busPaths, opencodeNeedsStandalone, OPENCODE_PASSTHROUGH_SUBCOMMANDS, OPENCODE_STANDALONE } from '@main/agent-bus/contract';

const paths = busPaths('/home/u');

describe('opencodeConfigFile', () => {
  it('is written at paths.opencodeConfig with mode 0600', () => {
    const file = opencodeConfigFile(paths);
    expect(file.path).toBe('/home/u/.metaide/agent-bus/opencode.json');
    expect(file.mode).toBe(0o600);
  });

  it('declares only mcp.servers.metaide as a remote server reading URL and token from the env', () => {
    expect(JSON.parse(opencodeConfigFile(paths).content)).toEqual({
      $schema: 'https://opencode.ai/config.json',
      mcp: {
        servers: {
          metaide: {
            type: 'remote',
            url: '{env:METAIDE_BUS_URL}/opencode',
            headers: { Authorization: 'Bearer {env:METAIDE_BUS_TOKEN}' },
            oauth: false,
          },
        },
      },
    });
  });

  it('adds no permission rules', () => {
    const doc = JSON.parse(opencodeConfigFile(paths).content) as Record<string, unknown>;
    expect(doc).not.toHaveProperty('permission');
    expect(opencodeConfigFile(paths).content).not.toMatch(/permission/);
  });

  it('exports the env name opencode reads', () => {
    expect(OPENCODE_CONFIG_ENV).toBe('OPENCODE_CONFIG');
  });
});

describe('opencodeArgv — --standalone right after argv[0] for every session form', () => {
  it.each([
    [['opencode'], ['opencode', '--standalone']],
    [['opencode', '--continue'], ['opencode', '--standalone', '--continue']],
    [['opencode', '-c'], ['opencode', '--standalone', '-c']],
    [['/usr/bin/opencode', '--prompt', 'hi'], ['/usr/bin/opencode', '--standalone', '--prompt', 'hi']],
    [['opencode', 'run', 'hello'], ['opencode', '--standalone', 'run', 'hello']],
    [['opencode', 'run'], ['opencode', '--standalone', 'run']],
  ])('%j -> %j', (argv, expected) => {
    expect(opencodeArgv(argv)).toEqual(expected);
  });

  it.each([
    [['opencode', '.']],
    [['opencode', '..']],
    [['opencode', '/home/u/proj']],
    [['opencode', '~/proj']],
    [['opencode', './sub dir']],
    [['opencode', 'myproj']],
    [['opencode', 'runner']],
    [['opencode', 'Service']],
    [['opencode', '']],
    [['opencode', 'proj', '--continue']],
  ])('a project folder %j is a session too', (argv) => {
    expect(opencodeArgv(argv)).toEqual([argv[0], '--standalone', ...argv.slice(1)]);
  });

  it.each(OPENCODE_PASSTHROUGH_SUBCOMMANDS.map((sub) => [['opencode', sub, 'x']]))('subcommand %j passes through untouched', (argv) => {
    expect(opencodeArgv(argv)).toEqual(argv);
  });

  it('passes through every subcommand opencode 2.4.3 lists except run', () => {
    expect([...OPENCODE_PASSTHROUGH_SUBCOMMANDS].sort()).toEqual([
      'acp', 'api', 'auth', 'debug', 'machine', 'mcp', 'mini', 'models', 'pair', 'plugin', 'reload', 'serve', 'service',
      'session', 'stats', 'uninstall', 'update', 'upgrade',
    ]);
  });

  it.each([
    [['opencode', '--standalone']],
    [['opencode', '--continue', '--standalone']],
    [['opencode', 'run', '--standalone', 'x']],
    [['opencode', '.', '--standalone']],
  ])('%j already standalone is not doubled', (argv) => {
    expect(opencodeArgv(argv)).toEqual(argv);
  });

  it('never mutates its input', () => {
    const argv = ['opencode', 'run', 'x'];
    opencodeArgv(argv);
    expect(argv).toEqual(['opencode', 'run', 'x']);
  });
});

describe('opencodeNeedsStandalone', () => {
  it.each([
    [['opencode'], true], [['opencode', '.'], true], [['opencode', 'run'], true], [['opencode', '-s', 'id'], true],
    [['opencode', 'mcp', 'list'], false], [['opencode', '--standalone'], false], [['opencode', 'x', '--standalone'], false],
    [['opencode', '--server', 'http://h:1'], false], [['opencode', '--server=http://h:1', 'run', 'hi'], false],
    [['opencode', 'run', 'hi', '--server', 'http://h:1'], false], [['opencode', '.', '--server=u'], false],
    [['opencode', '--servers'], true], [['opencode', '--server-x'], true], [['opencode', 'run', 'server'], true],
  ])('%j -> %s', (argv, expected) => {
    expect(opencodeNeedsStandalone(argv)).toBe(expected);
  });

  it('uses the flag opencode documents', () => {
    expect(OPENCODE_STANDALONE).toBe('--standalone');
  });
});
