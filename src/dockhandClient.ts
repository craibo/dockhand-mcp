// src/dockhandClient.ts

export class DockhandError extends Error {
  status: number;
  details?: string;

  constructor(status: number, message: string, details?: string) {
    super(message);
    this.name = 'DockhandError';
    this.status = status;
    this.details = details;
  }
}

export interface DockhandClient {
  get<T>(path: string, params?: QueryParams): Promise<T>;
  getText(path: string, params?: QueryParams): Promise<string>;
  post<T>(path: string, body?: unknown, params?: QueryParams): Promise<T>;
  postJob<T>(path: string, body?: unknown, params?: QueryParams): Promise<T>;
  put<T>(path: string, body?: unknown, params?: QueryParams): Promise<T>;
  del<T>(path: string, params?: QueryParams): Promise<T>;
}

type QueryParams = Record<string, string | number | boolean | undefined>;

function buildUrl(baseUrl: string, path: string, params?: QueryParams): string {
  const base = baseUrl.replace(/\/$/, '');
  const normalizedPath = path.startsWith('/') ? path : `/${path}`;
  // URL parsing resolves "." and ".." segments (also percent-encoded), which would let a tool
  // argument redirect the request to another endpoint.
  if (normalizedPath.split('/').some((segment) => /^(\.|%2e){1,2}$/i.test(segment))) {
    throw new Error(`Invalid path segment in "${normalizedPath}"`);
  }
  const url = new URL(`${base}${normalizedPath}`);
  if (params) {
    for (const [key, value] of Object.entries(params)) {
      if (value !== undefined) {
        url.searchParams.set(key, String(value));
      }
    }
  }
  return url.toString();
}

async function parseErrorBody(response: Response): Promise<{ message: string; details?: string }> {
  const text = await response.text();
  try {
    const parsed = JSON.parse(text) as { error?: string; details?: string };
    if (parsed && typeof parsed.error === 'string') {
      return { message: parsed.error, details: parsed.details };
    }
  } catch {
    // not JSON, fall through
  }
  return { message: text || response.statusText };
}

// Writes get far longer: updates and image pulls block until Dockhand has finished.
const DEFAULT_TIMEOUTS = { readMs: 60_000, writeMs: 15 * 60_000 };

export function createDockhandClient(
  config: { dockhandUrl: string; dockhandApiToken: string },
  timeouts = DEFAULT_TIMEOUTS
): DockhandClient {
  async function send(
    method: string,
    path: string,
    params?: QueryParams,
    body?: unknown,
    accept: string = 'application/json'
  ): Promise<string> {
    const url = buildUrl(config.dockhandUrl, path, params);
    const timeoutMs = method === 'GET' ? timeouts.readMs : timeouts.writeMs;

    try {
      const response = await fetch(url, {
        method,
        headers: {
          Authorization: `Bearer ${config.dockhandApiToken}`,
          Accept: accept,
          ...(body !== undefined ? { 'Content-Type': 'application/json' } : {})
        },
        body: body !== undefined ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(timeoutMs)
      });

      if (!response.ok) {
        const { message, details } = await parseErrorBody(response);
        throw new DockhandError(response.status, message, details);
      }

      // Listings answer 200 and empty when the Docker host is down; only this header says so.
      const environmentError = response.headers.get('X-Dockhand-Env-Error');
      if (environmentError) {
        throw new Error(
          `Dockhand cannot reach this environment (${environmentError}), so an empty result does not mean there is nothing there`
        );
      }

      return await response.text();
    } catch (error) {
      if (error instanceof Error && error.name === 'TimeoutError') {
        const note = method === 'GET' ? '' : ' — the operation may still be running';
        throw new Error(`Dockhand did not respond within ${timeoutMs / 1000}s${note}`);
      }
      throw error;
    }
  }

  async function request<T>(...args: Parameters<typeof send>): Promise<T> {
    const text = await send(...args);
    return text.length === 0 ? (undefined as T) : (JSON.parse(text) as T);
  }

  return {
    get: (path, params) => request('GET', path, params),
    getText: (path, params) => send('GET', path, params, undefined, 'text/plain'),
    post: (path, body, params) => request('POST', path, params, body),
    postJob: (path, body, params) => request('POST', path, params, body, 'application/json, text/event-stream'),
    put: (path, body, params) => request('PUT', path, params, body),
    del: (path, params) => request('DELETE', path, params)
  };
}
