import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { OperationError } from '../domain/errors';

const authenticatedFetchMock = vi.fn();
const parseApiResponseMock = vi.fn();

vi.mock('./apiClient', () => ({
  authenticatedFetch: (...args: unknown[]) => authenticatedFetchMock(...args),
  parseApiResponse: (...args: unknown[]) => parseApiResponseMock(...args),
}));

import {
  generateVideo,
  recoverVideoOperation,
  verifyVideoStatus,
} from './geminiService';

function getHeader(init: RequestInit | undefined, name: string): string | null {
  if (!init?.headers) return null;
  if (init.headers instanceof Headers) return init.headers.get(name);
  if (Array.isArray(init.headers)) {
    const entry = init.headers.find(([k]) => k.toLowerCase() === name.toLowerCase());
    return entry ? entry[1] : null;
  }
  const record = init.headers as Record<string, string>;
  const foundKey = Object.keys(record).find(k => k.toLowerCase() === name.toLowerCase());
  return foundKey ? record[foundKey] : null;
}

describe('geminiService video identity & recovery contracts', () => {
  const validRequestId = '550e8400-e29b-41d4-a716-446655440000';

  beforeEach(() => {
    authenticatedFetchMock.mockReset();
    parseApiResponseMock.mockReset();
    vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:mock-video-url');
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('rejects non-UUID-v4 requestId in generateVideo before calling the API', async () => {
    await expect(
      generateVideo('a futuristic city', '16:9', 'invalid-id')
    ).rejects.toMatchObject({
      code: 'VALIDATION_ERROR',
    });

    expect(authenticatedFetchMock).not.toHaveBeenCalled();
  });

  it('propagates the exact requestId header across videoStart and videoStatus polling', async () => {
    vi.useFakeTimers();

    authenticatedFetchMock
      .mockResolvedValueOnce(new Response('{}', { status: 200 }))
      .mockResolvedValueOnce(new Response('{}', { status: 200 }))
      .mockResolvedValueOnce({
        ok: true,
        blob: async () => new Blob(['video-bytes'], { type: 'video/mp4' }),
      } as unknown as Response);

    parseApiResponseMock
      .mockResolvedValueOnce({ operationId: 'op-video-123' })
      .mockResolvedValueOnce({
        done: true,
        videoUrl: '/api/video?operationId=op-video-123',
      });

    const onOperationId = vi.fn();
    const onPolling = vi.fn();

    const promise = generateVideo('cyberpunk rain', '16:9', validRequestId, {
      onOperationId,
      onPolling,
    });

    await vi.advanceTimersByTimeAsync(5000);
    const resultUrl = await promise;

    expect(resultUrl).toBe('blob:mock-video-url');
    expect(onOperationId).toHaveBeenCalledWith('op-video-123');
    expect(onPolling).toHaveBeenCalledWith(1);

    // Verifica que videoStart y videoStatus conservaron el mismo X-Request-Id
    expect(authenticatedFetchMock).toHaveBeenCalledTimes(3);
    const [startUrl, startInit] = authenticatedFetchMock.mock.calls[0] as [string, RequestInit];
    const [statusUrl, statusInit] = authenticatedFetchMock.mock.calls[1] as [string, RequestInit];

    expect(startUrl).toBe('/api/gemini');
    expect(getHeader(startInit, 'X-Request-Id')).toBe(validRequestId);
    expect(JSON.parse(String(startInit.body))).toEqual({
      action: 'videoStart',
      payload: { prompt: 'cyberpunk rain', aspectRatio: '16:9' },
    });

    expect(statusUrl).toBe('/api/gemini');
    expect(getHeader(statusInit, 'X-Request-Id')).toBe(validRequestId);
    expect(JSON.parse(String(statusInit.body))).toEqual({
      action: 'videoStatus',
      payload: { operationId: 'op-video-123', requestId: validRequestId },
    });
  });

  it('throws OperationError(TIMEOUT) when 60 polling attempts finish without completion', async () => {
    vi.useFakeTimers();

    authenticatedFetchMock.mockResolvedValue(new Response('{}', { status: 200 }));
    parseApiResponseMock.mockImplementation(async (_res, _msg) => {
      if (parseApiResponseMock.mock.calls.length === 1) {
        return { operationId: 'op-slow-999' };
      }
      return { done: false, videoUrl: null };
    });

    const promise = generateVideo('slow render', '9:16', validRequestId);
    const assertion = expect(promise).rejects.toMatchObject({
      code: 'TIMEOUT',
    });

    await vi.advanceTimersByTimeAsync(60 * 5000);
    await assertion;
    expect(authenticatedFetchMock).toHaveBeenCalledTimes(61);
  });

  it('recovers a completed video operation using only requestId when operationId was lost (T-04, T-05)', async () => {
    authenticatedFetchMock
      .mockResolvedValueOnce(new Response('{}', { status: 200 }))
      .mockResolvedValueOnce({
        ok: true,
        blob: async () => new Blob(['recovered-video'], { type: 'video/mp4' }),
      } as unknown as Response);

    parseApiResponseMock.mockResolvedValueOnce({
      operationId: 'op-recovered-55',
      done: true,
      videoUrl: '/api/video?operationId=op-recovered-55',
    });

    const outcome = await recoverVideoOperation({ requestId: validRequestId });

    expect(outcome).toEqual({
      status: 'READY',
      operationId: 'op-recovered-55',
      videoUrl: 'blob:mock-video-url',
    });

    const [, init] = authenticatedFetchMock.mock.calls[0] as [string, RequestInit];
    expect(getHeader(init, 'X-Request-Id')).toBe(validRequestId);
    expect(JSON.parse(String(init.body))).toEqual({
      action: 'videoStatus',
      payload: { requestId: validRequestId },
    });
  });

  it('returns RUNNING when recoverVideoOperation finds an in-progress operation', async () => {
    authenticatedFetchMock.mockResolvedValueOnce(new Response('{}', { status: 200 }));
    parseApiResponseMock.mockResolvedValueOnce({
      operationId: 'op-in-progress-1',
      done: false,
      videoUrl: null,
    });

    const outcome = await recoverVideoOperation({
      requestId: validRequestId,
      operationId: 'op-in-progress-1',
    });

    expect(outcome).toEqual({
      status: 'RUNNING',
      operationId: 'op-in-progress-1',
    });
    expect(authenticatedFetchMock).toHaveBeenCalledTimes(1);
  });

  it('returns FAILED in verifyVideoStatus when done is true but videoUrl is null', async () => {
    authenticatedFetchMock.mockResolvedValueOnce(new Response('{}', { status: 200 }));
    parseApiResponseMock.mockResolvedValueOnce({
      operationId: 'op-failed-7',
      done: true,
      videoUrl: null,
    });

    const outcome = await verifyVideoStatus('op-failed-7', validRequestId);

    expect(outcome).toEqual({
      status: 'FAILED',
      operationId: 'op-failed-7',
    });
  });
});
