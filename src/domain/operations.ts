export const OPERATION_STATUSES = new Set([
  'IDLE',
  'PENDING',
  'VALIDATING',
  'STARTING',
  'PROCESSING',
  'RUNNING',
  'POLLING',
  'COMPLETED',
  'READY',
  'FAILED',
  'TIMEOUT',
  'CANCELLED',
] as const);

export type OperationStatus =
  | 'IDLE'
  | 'PENDING'
  | 'VALIDATING'
  | 'STARTING'
  | 'PROCESSING'
  | 'RUNNING'
  | 'POLLING'
  | 'COMPLETED'
  | 'READY'
  | 'FAILED'
  | 'TIMEOUT'
  | 'CANCELLED';

export interface OperationIdentity {
  requestId: string;
  operationId?: string;
  providerOperationId?: string;
}

export interface PersistedOperationIntent {
  requestId: string;
  operationId?: string;
  capability: string;
  status: OperationStatus;
  startedAt: number;
  retry: number;
  updatedAt: string;
}

export function isValidOperationStatus(value: unknown): value is OperationStatus {
  return typeof value === 'string' &&
    (OPERATION_STATUSES as Set<string>).has(value);
}

export function mapBackendStatusToClientStatus(backendStatus: string): OperationStatus {
  switch (backendStatus.toLowerCase()) {
    case 'pending':
      return 'PENDING';
    case 'processing':
    case 'running':
      return 'POLLING';
    case 'complete':
    case 'completed':
      return 'COMPLETED';
    case 'ready':
      return 'READY';
    case 'failed':
      return 'FAILED';
    case 'uncertain':
    case 'timeout':
      return 'TIMEOUT';
    case 'cancelled':
      return 'CANCELLED';
    default:
      return 'POLLING';
  }
}

export interface OperationState<TResult = unknown> {
  status: OperationStatus;
  operationId?: string;
  requestId?: string;
  providerOperationId?: string;
  result?: TResult;
  error?: unknown;
  errorCode?: string;
  startedAt?: number;
  elapsedMs?: number;
  attempt?: number;
  retry?: number;
  createdAt: string;
  updatedAt: string;
}
