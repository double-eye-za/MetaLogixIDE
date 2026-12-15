/**
 * installP2pHandlerNoiseFilter wraps console.error so the expected
 * p2p:rpc-call handler throws Electron auto-logs don't flood main.log.
 * Any OTHER console.error — including a p2p:rpc-call error whose reason
 * we don't recognise — still passes through.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { installP2pHandlerNoiseFilter } from '@main/startup/suppress-p2p-handler-noise';

let uninstall: () => void;
let original: typeof console.error;
let sink: ReturnType<typeof vi.fn>;

beforeEach(() => {
  sink = vi.fn();
  original = console.error;
  console.error = sink as unknown as typeof console.error;
  uninstall = installP2pHandlerNoiseFilter();
});

afterEach(() => {
  uninstall();
  console.error = original;
});

describe('installP2pHandlerNoiseFilter', () => {
  const PREFIX = "Error occurred in handler for 'p2p:rpc-call':";

  it('drops a host-offline rpc-call throw', () => {
    console.error(`${PREFIX}`, new Error('host offline'));
    expect(sink).not.toHaveBeenCalled();
  });

  it('drops an rpc peer closed throw (RpcError class name)', () => {
    class RpcError extends Error { constructor(msg: string) { super(msg); this.name = 'RpcError'; } }
    console.error(`${PREFIX}`, new RpcError('rpc peer closed'));
    expect(sink).not.toHaveBeenCalled();
  });

  it('drops the grant-missing throw', () => {
    class RpcError extends Error { constructor(msg: string) { super(msg); this.name = 'RpcError'; } }
    console.error(`${PREFIX}`, new RpcError('workspace access requires a grant from the host'));
    expect(sink).not.toHaveBeenCalled();
  });

  it('passes a NEW p2p:rpc-call error through — only listed ones are expected states', () => {
    console.error(`${PREFIX}`, new Error('some brand new failure'));
    expect(sink).toHaveBeenCalledTimes(1);
  });

  it('never touches console.error calls on other channels', () => {
    console.error('Something else entirely', new Error('boom'));
    expect(sink).toHaveBeenCalledTimes(1);
  });

  it('uninstall restores the original console.error', () => {
    uninstall();
    console.error(`${PREFIX}`, new Error('host offline'));
    expect(sink).toHaveBeenCalledTimes(1);
  });
});
