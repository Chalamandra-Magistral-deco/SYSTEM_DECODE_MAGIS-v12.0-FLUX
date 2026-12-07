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

export function isValidOperationStatus(value: unknown): value is OperationStatus {
  return typeof value === 'string' && 
         (OPERATION_STATUSES as Set<string>).has(value);
}

export interface OperationState<TResult = unknown> {
  status: OperationStatus;
  operationId?: string;
  requestId?: string;
  result?: TResult;
  errorCode?: string;
  startedAt?: number;
  elapsedMs?: number;
  retry?: number;
  createdAt: string;
  updatedAt: string;
}
