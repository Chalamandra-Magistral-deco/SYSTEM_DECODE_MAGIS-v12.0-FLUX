import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { OperationError } from '../domain/errors';
import { mapBackendStatusToClientStatus } from '../domain/operations';

const hookSlots: unknown[] = [];
let slotCursor = 0;

vi.mock('react', () => ({
  useState: <T,>(initial: T | (() => T)) => {
    const idx = slotCursor++;
    if (!(idx in hookSlots)) {
      hookSlots[idx] = typeof initial === 'function' ? (initial as () => T)() : initial;
    }
    const setState = (updater: T | ((prev: T) => T)) => {
      hookSlots[idx] = typeof updater === 'function'
        ? (updater as (prev: T) => T)(hookSlots[idx] as T)
        : updater;
    };
    return [hookSlots[idx] as T, setState] as const;
  },
  useRef: <T,>(initial: T) => {
    const idx = slotCursor++;
    if (!(idx in hookSlots)) {
      hookSlots[idx] = { current: initial };
    }
    return hookSlots[idx] as { current: T };
  },
  useCallback: <T extends (...args: never[]) => unknown>(fn: T) => {
    slotCursor++;
    return fn;
  },
  useEffect: (effect: () => void | (() => void)) => {
    slotCursor++;
    effect();
  },
}));

import { useOperation } from './useOperation';

const UUID_V4_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function createMockSessionStorage() {
  const store = new Map<string, string>();
  return {
    getItem: (key: string) => (store.has(key) ? store.get(key)! : null),
    setItem: (key: string, value: string) => {
      store.set(key, String(value));
    },
    removeItem: (key: string) => {
      store.delete(key);
    },
    clear: () => {
      store.clear();
    },
  };
}

function mountHook<TResult>(options?: { storageKey?: string; capability?: string }) {
  hookSlots.length = 0;
  const render = () => {
    slotCursor = 0;
    return useOperation<TResult>(options);
  };
  render();
  return {
    get current() {
      return render();
    },
  };
}

describe('C-01/C-02 Operation Identity, Persistence & Recovery', () => {
  const storageKey = 'magis:test:video.generate';
  let mockStorage: ReturnType<typeof createMockSessionStorage>;

  beforeEach(() => {
    hookSlots.length = 0;
    slotCursor = 0;
    mockStorage = createMockSessionStorage();
    vi.stubGlobal('window', {
      sessionStorage: mockStorage,
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('maps backend statuses without conflating completed/ready or uncertain/failed', () => {
    expect(mapBackendStatusToClientStatus('pending')).toBe('PENDING');
    expect(mapBackendStatusToClientStatus('processing')).toBe('POLLING');
    expect(mapBackendStatusToClientStatus('complete')).toBe('COMPLETED');
    expect(mapBackendStatusToClientStatus('ready')).toBe('READY');
    expect(mapBackendStatusToClientStatus('uncertain')).toBe('TIMEOUT');
    expect(mapBackendStatusToClientStatus('timeout')).toBe('TIMEOUT');
    expect(mapBackendStatusToClientStatus('failed')).toBe('FAILED');
  });

  it('generates a distinct UUID v4 requestId per new intent and allows new intent after READY (T-01, T-08, T-09)', async () => {
    const hook = mountHook<string>({ storageKey });
    const capturedIds: string[] = [];

    const firstResult = await hook.current.startNewIntent(async ({ requestId, setOperationId }) => {
      capturedIds.push(requestId);
      setOperationId('op-1111');
      return 'blob:video-1';
    });

    expect(firstResult).toBe('blob:video-1');
    expect(capturedIds).toHaveLength(1);
    expect(UUID_V4_RE.test(capturedIds[0])).toBe(true);
    expect(hook.current.state.status).toBe('READY');
    expect(hook.current.state.operationId).toBe('op-1111');
    expect(mockStorage.getItem(storageKey)).toBeNull();

    const secondResult = await hook.current.startNewIntent(async ({ requestId, setOperationId }) => {
      capturedIds.push(requestId);
      setOperationId('op-2222');
      return 'blob:video-2';
    });

    expect(secondResult).toBe('blob:video-2');
    expect(capturedIds).toHaveLength(2);
    expect(UUID_V4_RE.test(capturedIds[1])).toBe(true);
    expect(capturedIds[1]).not.toBe(capturedIds[0]);
    expect(hook.current.state.status).toBe('READY');
    expect(hook.current.state.operationId).toBe('op-2222');
  });

  it('preserves requestId and operationId across retryTechnical after TIMEOUT (T-06, T-07)', async () => {
    const hook = mountHook<string>({ storageKey });
    const seenRequestIds: string[] = [];

    await expect(
      hook.current.startNewIntent(async ({ requestId, setOperationId }) => {
        seenRequestIds.push(requestId);
        setOperationId('op-timeout-01');
        throw new OperationError('TIMEOUT');
      })
    ).rejects.toMatchObject({ code: 'TIMEOUT' });

    expect(hook.current.state.status).toBe('TIMEOUT');
    const originalRequestId = hook.current.state.requestId!;
    expect(UUID_V4_RE.test(originalRequestId)).toBe(true);
    expect(JSON.parse(mockStorage.getItem(storageKey)!).requestId).toBe(originalRequestId);

    const recoveredResult = await hook.current.retryTechnical(async ({ requestId }) => {
      seenRequestIds.push(requestId);
      return 'blob:video-retried';
    });

    expect(recoveredResult).toBe('blob:video-retried');
    expect(seenRequestIds).toEqual([originalRequestId, originalRequestId]);
    expect(hook.current.state.requestId).toBe(originalRequestId);
    expect(hook.current.state.operationId).toBe('op-timeout-01');
    expect(hook.current.state.retry).toBe(1);
    expect(hook.current.state.status).toBe('READY');
    expect(mockStorage.getItem(storageKey)).toBeNull();
  });

  it('rejects retryTechnical when no prior intent exists', async () => {
    const hook = mountHook<string>({ storageKey });
    await expect(
      hook.current.retryTechnical(async () => 'blob:never')
    ).rejects.toThrow(/without an existing requestId/i);
  });

  it('restores persisted intent after simulated page reload and recovers via requestId (T-04, T-05)', async () => {
    const persistedRequestId = '550e8400-e29b-41d4-a716-446655440000';
    mockStorage.setItem(
      storageKey,
      JSON.stringify({
        requestId: persistedRequestId,
        capability: 'videoStart',
        status: 'POLLING',
        startedAt: Date.now() - 4000,
        retry: 0,
        updatedAt: new Date().toISOString(),
      })
    );

    const reloadedHook = mountHook<string>({ storageKey });
    expect(reloadedHook.current.state.status).toBe('TIMEOUT');
    expect(reloadedHook.current.state.requestId).toBe(persistedRequestId);
    expect(reloadedHook.current.state.operationId).toBeUndefined();

    const recoverer = vi.fn(async (identity: { requestId: string; operationId?: string }) => {
      expect(identity.requestId).toBe(persistedRequestId);
      return {
        status: 'READY' as const,
        operationId: 'op-recovered-99',
        result: 'blob:video-recovered',
      };
    });

    const outcome = await reloadedHook.current.recover(recoverer);
    expect(recoverer).toHaveBeenCalledTimes(1);
    expect(outcome?.status).toBe('READY');
    expect(reloadedHook.current.state.status).toBe('READY');
    expect(reloadedHook.current.state.requestId).toBe(persistedRequestId);
    expect(reloadedHook.current.state.operationId).toBe('op-recovered-99');
    expect(reloadedHook.current.state.result).toBe('blob:video-recovered');
  });

  it('keeps TIMEOUT state when backend recovery reports operation is still RUNNING (T-06)', async () => {
    const persistedRequestId = '6ba7b810-9dad-41d1-80b4-00c04fd430c8';
    mockStorage.setItem(
      storageKey,
      JSON.stringify({
        requestId: persistedRequestId,
        operationId: 'op-running-77',
        capability: 'videoStart',
        status: 'TIMEOUT',
        startedAt: Date.now() - 10000,
        retry: 0,
        updatedAt: new Date().toISOString(),
      })
    );

    const hook = mountHook<string>({ storageKey });
    const outcome = await hook.current.recover(async () => ({
      status: 'RUNNING',
      operationId: 'op-running-77',
    }));

    expect(outcome?.status).toBe('RUNNING');
    expect(hook.current.state.status).toBe('TIMEOUT');
    expect(hook.current.state.requestId).toBe(persistedRequestId);
    expect(hook.current.state.operationId).toBe('op-running-77');
  });
});
