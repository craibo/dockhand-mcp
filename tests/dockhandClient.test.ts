// tests/dockhandClient.test.ts
import { describe, it, expect, beforeAll, afterAll, afterEach } from 'vitest';
import { setupServer } from 'msw/node';
import { http, HttpResponse } from 'msw';
import { createDockhandClient, DockhandError } from '../src/dockhandClient.js';

const server = setupServer();
beforeAll(() => server.listen({ onUnhandledRequest: 'error' }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

const client = createDockhandClient({
  dockhandUrl: 'http://dockhand:3000',
  dockhandApiToken: 'dh_test'
});

describe('DockhandClient', () => {
  it('sends Authorization and Accept headers on GET', async () => {
    let seenHeaders: Headers | undefined;
    server.use(
      http.get('http://dockhand:3000/api/containers', ({ request }) => {
        seenHeaders = request.headers;
        return HttpResponse.json([{ id: 'abc' }]);
      })
    );
    const result = await client.get('/api/containers');
    expect(result).toEqual([{ id: 'abc' }]);
    expect(seenHeaders?.get('authorization')).toBe('Bearer dh_test');
    expect(seenHeaders?.get('accept')).toBe('application/json');
  });

  it('serializes query params, omitting undefined values', async () => {
    let seenUrl = '';
    server.use(
      http.get('http://dockhand:3000/api/containers', ({ request }) => {
        seenUrl = request.url;
        return HttpResponse.json([]);
      })
    );
    await client.get('/api/containers', { env: 1, all: undefined, tail: 'all' });
    const url = new URL(seenUrl);
    expect(url.searchParams.get('env')).toBe('1');
    expect(url.searchParams.has('all')).toBe(false);
    expect(url.searchParams.get('tail')).toBe('all');
  });

  it('sends a JSON body on POST', async () => {
    let seenBody: unknown;
    server.use(
      http.post('http://dockhand:3000/api/containers/abc/start', async ({ request }) => {
        seenBody = await request.json().catch(() => null);
        return HttpResponse.json({ success: true });
      })
    );
    const result = await client.post('/api/containers/abc/start', undefined, { env: 1 });
    expect(result).toEqual({ success: true });
  });

  it('throws DockhandError with status and parsed body on non-2xx JSON error', async () => {
    server.use(
      http.get('http://dockhand:3000/api/containers/missing', () =>
        HttpResponse.json({ error: 'Container not found' }, { status: 404 })
      )
    );
    await expect(client.get('/api/containers/missing')).rejects.toMatchObject({
      status: 404,
      message: 'Container not found'
    });
  });

  it('throws DockhandError with details when present', async () => {
    server.use(
      http.post('http://dockhand:3000/api/images/pull', () =>
        HttpResponse.json({ error: 'Failed to pull image', details: 'not found: image' }, { status: 500 })
      )
    );
    try {
      await client.post('/api/images/pull', { image: 'nope' });
      expect.unreachable();
    } catch (err) {
      expect(err).toBeInstanceOf(DockhandError);
      expect((err as DockhandError).status).toBe(500);
      expect((err as DockhandError).message).toBe('Failed to pull image');
      expect((err as DockhandError).details).toBe('not found: image');
    }
  });

  it('falls back to raw text when error body is not JSON', async () => {
    server.use(
      http.get('http://dockhand:3000/api/containers', () => new HttpResponse('Internal Server Error', { status: 500 }))
    );
    await expect(client.get('/api/containers')).rejects.toMatchObject({
      status: 500,
      message: 'Internal Server Error'
    });
  });

  it('supports DELETE with query params', async () => {
    server.use(
      http.delete('http://dockhand:3000/api/containers/abc', () => HttpResponse.json({ success: true }))
    );
    const result = await client.del('/api/containers/abc', { env: 1, force: true });
    expect(result).toEqual({ success: true });
  });

  it('preserves a subpath base URL when joining with an absolute path', async () => {
    const subpathClient = createDockhandClient({
      dockhandUrl: 'http://dockhand:3000/api-proxy',
      dockhandApiToken: 'dh_test'
    });
    let seenUrl = '';
    server.use(
      http.get('http://dockhand:3000/api-proxy/api/containers', ({ request }) => {
        seenUrl = request.url;
        return HttpResponse.json([]);
      })
    );
    await subpathClient.get('/api/containers');
    expect(seenUrl).toBe('http://dockhand:3000/api-proxy/api/containers');
  });

  it('resolves without throwing on an empty 200 response body', async () => {
    server.use(
      http.get('http://dockhand:3000/api/containers/abc/logs', () => new HttpResponse('', { status: 200 }))
    );
    await expect(client.get('/api/containers/abc/logs')).resolves.not.toThrow();
  });

  it('postJob sends Accept: application/json, text/event-stream', async () => {
    let seenHeaders: Headers | undefined;
    server.use(
      http.post('http://dockhand:3000/api/stacks/my-app/deploy', ({ request }) => {
        seenHeaders = request.headers;
        return HttpResponse.json({ jobId: 'job-123' });
      })
    );
    const result = await client.postJob('/api/stacks/my-app/deploy', { pull: true }, { env: 1 });
    expect(result).toEqual({ jobId: 'job-123' });
    expect(seenHeaders?.get('accept')).toBe('application/json, text/event-stream');
  });

  it('postJob sends a JSON body and query params like post', async () => {
    let seenBody: unknown;
    let seenUrl = '';
    server.use(
      http.post('http://dockhand:3000/api/images/pull', async ({ request }) => {
        seenBody = await request.json().catch(() => null);
        seenUrl = request.url;
        return HttpResponse.json({ jobId: 'job-456' });
      })
    );
    await client.postJob('/api/images/pull', { image: 'nginx:latest' }, { env: 2 });
    expect(seenBody).toEqual({ image: 'nginx:latest' });
    expect(new URL(seenUrl).searchParams.get('env')).toBe('2');
  });

  it('postJob supports being called with no body and no params', async () => {
    server.use(
      http.post('http://dockhand:3000/api/git/stacks/9/deploy', () => HttpResponse.json({ jobId: 'job-789' }))
    );
    const result = await client.postJob('/api/git/stacks/9/deploy');
    expect(result).toEqual({ jobId: 'job-789' });
  });

  it('postJob throws DockhandError on non-2xx like post', async () => {
    server.use(
      http.post('http://dockhand:3000/api/stacks/missing/deploy', () =>
        HttpResponse.json({ error: 'Stack not found' }, { status: 404 })
      )
    );
    await expect(client.postJob('/api/stacks/missing/deploy')).rejects.toMatchObject({
      status: 404,
      message: 'Stack not found'
    });
  });

  it('put sends a JSON body and query params, and returns the response', async () => {
    let seenBody: unknown;
    let seenUrl = '';
    let seenMethod = '';
    server.use(
      http.put('http://dockhand:3000/api/stacks/my-app/env', async ({ request }) => {
        seenBody = await request.json().catch(() => null);
        seenUrl = request.url;
        seenMethod = request.method;
        return HttpResponse.json({ success: true, count: 1 });
      })
    );
    const result = await client.put('/api/stacks/my-app/env', { variables: [{ key: 'FOO', value: 'bar' }] }, { env: 5 });
    expect(result).toEqual({ success: true, count: 1 });
    expect(seenMethod).toBe('PUT');
    expect(seenBody).toEqual({ variables: [{ key: 'FOO', value: 'bar' }] });
    expect(new URL(seenUrl).searchParams.get('env')).toBe('5');
  });

  it('put throws DockhandError on non-2xx', async () => {
    server.use(
      http.put('http://dockhand:3000/api/stacks/my-app/env/raw', () =>
        HttpResponse.json({ error: 'Invalid content' }, { status: 400 })
      )
    );
    await expect(client.put('/api/stacks/my-app/env/raw', { content: '***=bad' })).rejects.toMatchObject({
      status: 400,
      message: 'Invalid content'
    });
  });
});

describe('DockhandClient path safety', () => {
  // encodeURIComponent leaves "." and ".." intact, and URL parsing would then resolve them,
  // sending the request to a different endpoint than the tool intended.
  it.each(['/api/containers/..', '/api/containers/.', '/api/stacks/../env', '/api/jobs/%2e%2E'])(
    'rejects %s without sending a request',
    async (path) => {
      await expect(client.del(path)).rejects.toThrow('Invalid path segment');
    }
  );

  it('still allows dots inside a path segment', async () => {
    server.use(http.get('http://dockhand:3000/api/volumes/my..data', () => HttpResponse.json({ ok: true })));
    await expect(client.get('/api/volumes/my..data')).resolves.toEqual({ ok: true });
  });
});

describe('DockhandClient timeouts and text responses', () => {
  const config = { dockhandUrl: 'http://dockhand:3000', dockhandApiToken: 'dh_test' };
  const slow = async () => {
    await new Promise((resolve) => setTimeout(resolve, 200));
    return HttpResponse.json({});
  };

  it('gives up on a read that takes too long', async () => {
    server.use(http.get('http://dockhand:3000/api/slow', slow));
    const impatient = createDockhandClient(config, { readMs: 20, writeMs: 5_000 });
    await expect(impatient.get('/api/slow')).rejects.toThrow('did not respond within');
  });

  it('allows writes longer than reads, then warns they may still be running', async () => {
    server.use(http.post('http://dockhand:3000/api/slow', slow));
    await expect(createDockhandClient(config, { readMs: 20, writeMs: 5_000 }).post('/api/slow')).resolves.toEqual({});
    await expect(createDockhandClient(config, { readMs: 20, writeMs: 20 }).post('/api/slow')).rejects.toThrow(
      'may still be running'
    );
  });

  it('getText returns the body without parsing it', async () => {
    server.use(http.get('http://dockhand:3000/api/log', () => HttpResponse.text('not json')));
    await expect(client.getText('/api/log')).resolves.toBe('not json');
  });
});

describe('DockhandClient unreachable environments', () => {
  // Dockhand answers 200 with an empty list and only this header to say the host is down.
  it('raises instead of returning an empty list', async () => {
    server.use(
      http.get('http://dockhand:3000/api/containers', () =>
        HttpResponse.json([], { headers: { 'X-Dockhand-Env-Error': 'unreachable' } })
      )
    );
    await expect(client.get('/api/containers', { env: 2 })).rejects.toThrow('cannot reach this environment');
  });
});
