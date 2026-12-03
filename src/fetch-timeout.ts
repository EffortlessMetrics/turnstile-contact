export interface FetchTimeoutOptions extends RequestInit {
  timeout?: number;
}

export class FetchTimeoutError extends Error {
  constructor(url: string, timeout: number) {
    super(`Fetch timeout after ${timeout}ms: ${url}`);
    this.name = "FetchTimeoutError";
  }
}

export function fetchWithTimeout(
  url: string | URL | Request,
  options: FetchTimeoutOptions = {},
): Promise<Response> {
  return fetchAndReadWithTimeout(url, options, (response) => response);
}

export async function fetchAndReadWithTimeout<T>(
  url: string | URL | Request,
  options: FetchTimeoutOptions,
  read: (response: Response) => T | Promise<T>,
): Promise<T> {
  const { timeout = 30000, signal, ...fetchOptions } = options;
  const run = async (signal: AbortSignal) =>
    read(await fetch(url, { ...fetchOptions, signal }));

  if (typeof AbortSignal !== "undefined" && "timeout" in AbortSignal && !signal) {
    try {
      return await run(AbortSignal.timeout(timeout));
    } catch (error) {
      if (
        error instanceof Error &&
        (error.name === "AbortError" || error.name === "TimeoutError")
      ) {
        throw new FetchTimeoutError(url.toString(), timeout);
      }
      throw error;
    }
  }

  const controller = new AbortController();
  let timeoutCause: "timeout" | "external" | null = null;

  const timeoutId = setTimeout(() => {
    timeoutCause = "timeout";
    controller.abort();
  }, timeout);

  const abortFromCaller = () => {
    if (timeoutCause !== "timeout") timeoutCause = "external";
    controller.abort();
  };
  if (signal?.aborted) abortFromCaller();
  else signal?.addEventListener("abort", abortFromCaller, { once: true });

  try {
    return await run(controller.signal);
  } catch (error) {
    if (
      error instanceof Error &&
      (error.name === "AbortError" || error.name === "TimeoutError") &&
      timeoutCause === "timeout"
    ) {
      throw new FetchTimeoutError(url.toString(), timeout);
    }
    throw error;
  } finally {
    clearTimeout(timeoutId);
    signal?.removeEventListener("abort", abortFromCaller);
  }
}
