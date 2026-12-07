import { useCallback, useEffect, useRef, useState } from 'react';
import { normalizeError, type OperationError } from '../domain/errors';
import type {
  OperationIdentity,
  OperationState,
  OperationStatus,
  PersistedOperationIntent,
} from '../domain/operations';

interface OperationContext {
  requestId: string;
  startedAt: number;
  setStatus: (status: 'RUNNING' | 'POLLING') => void;
  setOperationId: (operationId: string) => void;
  setAttempt: (attempt: number) => void;
}

interface TimedOutResult<TResult> {
  status: 'READY' | 'FAILED';
  result?: TResult;
  error?: OperationError;
}

interface RecoveryOutcome<TResult> {
  status: 'RUNNING' | 'READY' | 'FAILED' | 'UNCERTAIN';
  operationId?: string;
  result?: TResult;
  error?: OperationError;
}

interface UseOperationOptions {
  storageKey?: string;
  capability?: string;
}

type OperationRunner<TResult> = (context: OperationContext) => Promise<TResult>;
type OperationRecoverer<TResult> = (identity: OperationIdentity) => Promise<RecoveryOutcome<TResult>>;

const ALLOWED_TRANSITIONS: Record<OperationStatus, OperationStatus[]> = {
  IDLE: ['VALIDATING', 'POLLING', 'TIMEOUT'],
  PENDING: ['PROCESSING', 'POLLING', 'CANCELLED'],
  VALIDATING: ['FAILED', 'STARTING', 'CANCELLED'],
  STARTING: ['TIMEOUT', 'RUNNING', 'READY', 'FAILED', 'CANCELLED'],
  PROCESSING: ['RUNNING', 'COMPLETED', 'FAILED', 'TIMEOUT', 'CANCELLED'],
  RUNNING: ['TIMEOUT', 'FAILED', 'READY', 'POLLING', 'CANCELLED'],
  POLLING: ['PROCESSING', 'TIMEOUT', 'FAILED', 'READY', 'CANCELLED'],
  COMPLETED: ['READY'],
  READY: ['IDLE', 'VALIDATING'],
  FAILED: ['VALIDATING', 'IDLE'],
  TIMEOUT: ['POLLING', 'VALIDATING', 'IDLE', 'READY', 'FAILED'],
  CANCELLED: ['IDLE', 'VALIDATING'],
};

const TERMINAL_STATUSES: ReadonlySet<OperationStatus> = new Set([
  'READY',
  'FAILED',
  'CANCELLED',
]);

function readPersistedIntent(storageKey?: string): PersistedOperationIntent | null {
  if (!storageKey || typeof window === 'undefined' || !window.sessionStorage) {
    return null;
  }
  try {
    const raw = window.sessionStorage.getItem(storageKey);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as PersistedOperationIntent;
    if (!parsed || typeof parsed.requestId !== 'string' || !parsed.requestId) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

function writePersistedIntent(
  storageKey: string | undefined,
  intent: PersistedOperationIntent | null
): void {
  if (!storageKey || typeof window === 'undefined' || !window.sessionStorage) {
    return;
  }
  try {
    if (!intent) {
      window.sessionStorage.removeItem(storageKey);
    } else {
      window.sessionStorage.setItem(storageKey, JSON.stringify(intent));
    }
  } catch {
    // Ignore storage quota or private mode restrictions.
  }
}

const createInitialState = <TResult,>(
  persisted: PersistedOperationIntent | null
): OperationState<TResult> => {
  const nowIso = new Date().toISOString();
  if (persisted && !TERMINAL_STATUSES.has(persisted.status)) {
    return {
      status: 'TIMEOUT',
      requestId: persisted.requestId,
      operationId: persisted.operationId,
      retry: persisted.retry ?? 0,
      startedAt: persisted.startedAt,
      elapsedMs: Date.now() - persisted.startedAt,
      createdAt: persisted.updatedAt || nowIso,
      updatedAt: nowIso,
    };
  }
  return {
    status: 'IDLE',
    requestId: '',
    retry: 0,
    elapsedMs: 0,
    createdAt: nowIso,
    updatedAt: nowIso,
  };
};

export const useOperation = <TResult,>(options: UseOperationOptions = {}) => {
  const { storageKey, capability = 'videoStart' } = options;
  const initialPersisted = readPersistedIntent(storageKey);
  const [state, setState] = useState<OperationState<TResult>>(() =>
    createInitialState<TResult>(initialPersisted)
  );
  const statusRef = useRef<OperationStatus>(state.status);
  const activeRef = useRef(false);
  const identityRef = useRef<OperationIdentity | null>(
    initialPersisted && !TERMINAL_STATUSES.has(initialPersisted.status)
      ? {
          requestId: initialPersisted.requestId,
          operationId: initialPersisted.operationId,
        }
      : null
  );

  useEffect(() => {
    if (!storageKey) return;
    if (!state.requestId || TERMINAL_STATUSES.has(state.status)) {
      writePersistedIntent(storageKey, null);
      return;
    }
    writePersistedIntent(storageKey, {
      requestId: state.requestId,
      operationId: state.operationId,
      capability,
      status: state.status,
      startedAt: state.startedAt ?? Date.now(),
      retry: state.retry ?? 0,
      updatedAt: new Date().toISOString(),
    });
  }, [storageKey, capability, state.requestId, state.operationId, state.status, state.startedAt, state.retry]);

  const transition = useCallback((status: OperationStatus) => {
    const previousStatus = statusRef.current;
    if (previousStatus === status) return;
    if (!ALLOWED_TRANSITIONS[previousStatus].includes(status)) {
      throw new Error(`Invalid operation transition: ${previousStatus} → ${status}`);
    }

    statusRef.current = status;
    setState(current => ({
      ...current,
      status,
      updatedAt: new Date().toISOString(),
      elapsedMs: current.startedAt === undefined
        ? current.elapsedMs
        : Date.now() - current.startedAt,
    }));
  }, []);

  const execute = useCallback(async (
    runner: OperationRunner<TResult>,
    preserveIdentity: boolean
  ): Promise<TResult | undefined> => {
    if (activeRef.current) return undefined;

    if (preserveIdentity && !identityRef.current?.requestId) {
      throw new Error('Cannot perform a technical retry without an existing requestId.');
    }

    activeRef.current = true;
    const startedAt = Date.now();
    const requestId = preserveIdentity && identityRef.current?.requestId
      ? identityRef.current.requestId
      : crypto.randomUUID();
    const existingOperationId = preserveIdentity
      ? identityRef.current?.operationId
      : undefined;

    identityRef.current = {
      requestId,
      ...(existingOperationId ? { operationId: existingOperationId } : {}),
    };

    const nowIso = new Date().toISOString();
    setState(current => ({
      status: statusRef.current,
      requestId,
      operationId: existingOperationId,
      retry: preserveIdentity ? (current.retry ?? 0) + 1 : 0,
      startedAt,
      elapsedMs: 0,
      createdAt: preserveIdentity ? current.createdAt : nowIso,
      updatedAt: nowIso,
    }));

    try {
      transition('VALIDATING');
      transition('STARTING');
      const result = await runner({
        requestId,
        startedAt,
        setStatus: status => transition(status),
        setOperationId: operationId => {
          identityRef.current = { requestId, operationId };
          setState(current => ({ ...current, operationId, updatedAt: new Date().toISOString() }));
        },
        setAttempt: attempt => {
          setState(current => ({ ...current, attempt, updatedAt: new Date().toISOString() }));
        },
      });
      transition('READY');
      setState(current => ({
        ...current,
        result,
        updatedAt: new Date().toISOString(),
        elapsedMs: Date.now() - startedAt,
      }));
      return result;
    } catch (error) {
      const normalizedError: OperationError = normalizeError(error);
      transition(normalizedError.code === 'TIMEOUT' ? 'TIMEOUT' : 'FAILED');
      setState(current => ({
        ...current,
        error: normalizedError,
        updatedAt: new Date().toISOString(),
        elapsedMs: Date.now() - startedAt,
      }));
      throw normalizedError;
    } finally {
      activeRef.current = false;
    }
  }, [transition]);

  const startNewIntent = useCallback(
    (runner: OperationRunner<TResult>) => execute(runner, false),
    [execute]
  );

  const retryTechnical = useCallback(
    (runner: OperationRunner<TResult>) => execute(runner, true),
    [execute]
  );

  const run = useCallback(
    (runner: OperationRunner<TResult>, retry = false) => execute(runner, Boolean(retry)),
    [execute]
  );

  const recover = useCallback(async (
    recoverer: OperationRecoverer<TResult>,
    explicitRequestId?: string
  ): Promise<RecoveryOutcome<TResult> | undefined> => {
    if (activeRef.current) return undefined;

    const targetRequestId = explicitRequestId || identityRef.current?.requestId;
    if (!targetRequestId) return undefined;

    const targetIdentity: OperationIdentity = {
      requestId: targetRequestId,
      operationId: identityRef.current?.operationId,
    };

    activeRef.current = true;
    try {
      if (statusRef.current === 'IDLE' || statusRef.current === 'TIMEOUT') {
        transition('POLLING');
      }
      const outcome = await recoverer(targetIdentity);
      const resolvedOperationId = outcome.operationId || targetIdentity.operationId;
      identityRef.current = {
        requestId: targetRequestId,
        ...(resolvedOperationId ? { operationId: resolvedOperationId } : {}),
      };

      if (outcome.status === 'READY') {
        transition('READY');
        setState(current => ({
          ...current,
          requestId: targetRequestId,
          operationId: resolvedOperationId,
          result: outcome.result,
          updatedAt: new Date().toISOString(),
        }));
      } else if (outcome.status === 'FAILED') {
        transition('FAILED');
        setState(current => ({
          ...current,
          requestId: targetRequestId,
          operationId: resolvedOperationId,
          error: outcome.error,
          updatedAt: new Date().toISOString(),
        }));
      } else {
        transition('TIMEOUT');
        setState(current => ({
          ...current,
          requestId: targetRequestId,
          operationId: resolvedOperationId,
          updatedAt: new Date().toISOString(),
        }));
      }
      return outcome;
    } catch (error) {
      const normalizedError = normalizeError(error);
      if (statusRef.current === 'POLLING') {
        transition('TIMEOUT');
      }
      throw normalizedError;
    } finally {
      activeRef.current = false;
    }
  }, [transition]);

  const settleTimedOut = useCallback((outcome: TimedOutResult<TResult>) => {
    if (statusRef.current !== 'TIMEOUT') {
      throw new Error('Only timed-out operations can receive a late result.');
    }
    transition(outcome.status);
    setState(current => ({
      ...current,
      result: outcome.result,
      error: outcome.error,
      updatedAt: new Date().toISOString(),
      elapsedMs: current.startedAt === undefined
        ? current.elapsedMs
        : Date.now() - current.startedAt,
    }));
  }, [transition]);

  const getIdentity = useCallback(
    (): OperationIdentity | null => identityRef.current,
    []
  );

  return {
    state,
    run,
    startNewIntent,
    retryTechnical,
    recover,
    settleTimedOut,
    getIdentity,
  };
};
