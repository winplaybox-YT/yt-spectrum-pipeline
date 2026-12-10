export class HttpError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly body?: string,
  ) {
    super(message);
  }
}

/** Errors that will never succeed on retry (bad input, auth, quota). */
export class PermanentError extends Error {}

export function isRetryable(err: unknown): boolean {
  if (err instanceof PermanentError || (err as { nonRetryable?: boolean })?.nonRetryable) return false;
  if (err instanceof HttpError) return err.status === 408 || err.status === 425 || err.status === 429 || err.status >= 500;
  const status = (err as { code?: unknown; status?: unknown })?.status ?? (err as { code?: unknown })?.code;
  if (typeof status === "number") return status === 429 || status >= 500;
  return true;
}

export const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export async function withRetry<T>(
  fn: (attempt: number) => Promise<T>,
  opts: { retries: number; baseMs?: number; maxMs?: number; onRetry?: (err: unknown, attempt: number, delayMs: number) => void },
): Promise<T> {
  const base = opts.baseMs ?? 2000;
  const max = opts.maxMs ?? 60_000;
  for (let attempt = 0; ; attempt++) {
    try {
      return await fn(attempt);
    } catch (err) {
      if (attempt >= opts.retries || !isRetryable(err)) throw err;
      const delay = Math.min(max, base * 2 ** attempt) * (0.75 + Math.random() * 0.5);
      opts.onRetry?.(err, attempt + 1, Math.round(delay));
      await sleep(delay);
    }
  }
}
