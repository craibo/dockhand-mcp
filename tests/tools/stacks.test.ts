import { describe, it, expect, vi } from 'vitest';
import { McpServer } from '@modelcontextprotocol/server';
import { registerStackTools } from '../../src/tools/stacks.js';
import type { DockhandClient } from '../../src/dockhandClient.js';

function makeClient(overrides: Partial<DockhandClient> = {}): DockhandClient {
  return { get: vi.fn(), getText: vi.fn(), post: vi.fn(), postJob: vi.fn(), put: vi.fn(), del: vi.fn(), ...overrides };
}

async function callTool(server: McpServer, name: string, args: Record<string, unknown>) {
  // @ts-expect-error accessing internal registry for direct unit testing
  const tool = server._registeredTools[name];
  return tool.handler(args);
}

function hasTool(server: McpServer, name: string): boolean {
  // @ts-expect-error accessing internal registry for direct unit testing
  return name in server._registeredTools;
}

describe('registerStackTools', () => {
  it('list_stacks passes environmentId', async () => {
    const client = makeClient({ get: vi.fn().mockResolvedValue([{ name: 'my-app' }]) });
    const server = new McpServer({ name: 'test', version: '0.0.0' });
    registerStackTools(server, client, false);

    await callTool(server, 'list_stacks', { environmentId: 5 });
    expect(client.get).toHaveBeenCalledWith('/api/stacks', { env: 5 });
  });

  it('deploy_stack posts options via postJob and encodes the stack name', async () => {
    const client = makeClient({ postJob: vi.fn().mockResolvedValue({ jobId: 'job-1' }) });
    const server = new McpServer({ name: 'test', version: '0.0.0' });
    registerStackTools(server, client, false);

    const result = await callTool(server, 'deploy_stack', {
      environmentId: 5,
      stackName: 'my app',
      pull: true,
      build: false,
      forceRecreate: false
    });
    expect(client.postJob).toHaveBeenCalledWith(
      '/api/stacks/my%20app/deploy',
      { pull: true, build: false, forceRecreate: false },
      { env: 5 }
    );
    expect(result.content[0].text).toContain('job-1');
  });

  it('down_stack posts removeVolumes via postJob', async () => {
    const client = makeClient({ postJob: vi.fn().mockResolvedValue({ jobId: 'job-2' }) });
    const server = new McpServer({ name: 'test', version: '0.0.0' });
    registerStackTools(server, client, false);

    await callTool(server, 'down_stack', { environmentId: 5, stackName: 'my-app', removeVolumes: true });
    expect(client.postJob).toHaveBeenCalledWith('/api/stacks/my-app/down', { removeVolumes: true }, { env: 5 });
  });

  it('start_stack and stop_stack post to their own endpoints via postJob', async () => {
    const client = makeClient({ postJob: vi.fn().mockResolvedValue({ jobId: 'job-3' }) });
    const server = new McpServer({ name: 'test', version: '0.0.0' });
    registerStackTools(server, client, false);

    await callTool(server, 'start_stack', { environmentId: 5, stackName: 'my app' });
    expect(client.postJob).toHaveBeenLastCalledWith('/api/stacks/my%20app/start', undefined, { env: 5 });
    await callTool(server, 'stop_stack', { environmentId: 5, stackName: 'my-app' });
    expect(client.postJob).toHaveBeenLastCalledWith('/api/stacks/my-app/stop', undefined, { env: 5 });
  });

  it('restart_stack passes mode as a query param via postJob', async () => {
    const client = makeClient({ postJob: vi.fn().mockResolvedValue({ jobId: 'job-4' }) });
    const server = new McpServer({ name: 'test', version: '0.0.0' });
    registerStackTools(server, client, false);

    await callTool(server, 'restart_stack', { environmentId: 5, stackName: 'my-app', mode: 'ordered' });
    expect(client.postJob).toHaveBeenCalledWith('/api/stacks/my-app/restart', undefined, { env: 5, mode: 'ordered' });
  });

  it('omits mutating stack tools when readonly', () => {
    const server = new McpServer({ name: 'test', version: '0.0.0' });
    registerStackTools(server, makeClient(), true);
    expect(hasTool(server, 'deploy_stack')).toBe(false);
    for (const name of ['down_stack', 'start_stack', 'stop_stack', 'restart_stack']) {
      expect(hasTool(server, name)).toBe(false);
    }
    expect(hasTool(server, 'list_stacks')).toBe(true);
  });

  it('registers status but no cancel tools for deploy, down and lifecycle jobs', () => {
    const server = new McpServer({ name: 'test', version: '0.0.0' });
    registerStackTools(server, makeClient(), false);
    expect(hasTool(server, 'get_stack_deploy_status')).toBe(true);
    expect(hasTool(server, 'cancel_stack_deploy')).toBe(false);
    expect(hasTool(server, 'get_stack_down_status')).toBe(true);
    expect(hasTool(server, 'cancel_stack_down')).toBe(false);
    expect(hasTool(server, 'get_stack_lifecycle_status')).toBe(true);
    expect(hasTool(server, 'cancel_stack_lifecycle')).toBe(false);
  });

  it('get_stack_deploy_status calls client.get on the jobs endpoint', async () => {
    const client = makeClient({ get: vi.fn().mockResolvedValue({ status: 'done' }) });
    const server = new McpServer({ name: 'test', version: '0.0.0' });
    registerStackTools(server, client, false);

    await callTool(server, 'get_stack_deploy_status', { jobId: 'job-1' });
    expect(client.get).toHaveBeenCalledWith('/api/jobs/job-1');
  });

  it('omits cancel tools but keeps status tools when readonly', () => {
    const server = new McpServer({ name: 'test', version: '0.0.0' });
    registerStackTools(server, makeClient(), true);
    expect(hasTool(server, 'cancel_stack_deploy')).toBe(false);
    expect(hasTool(server, 'cancel_stack_down')).toBe(false);
    expect(hasTool(server, 'cancel_stack_lifecycle')).toBe(false);
    expect(hasTool(server, 'get_stack_deploy_status')).toBe(true);
    expect(hasTool(server, 'get_stack_down_status')).toBe(true);
    expect(hasTool(server, 'get_stack_lifecycle_status')).toBe(true);
  });

  it('get_stack_env passes environmentId and encodes stack name', async () => {
    const client = makeClient({
      get: vi.fn().mockResolvedValue({ variables: [{ key: 'FOO', value: 'bar', isSecret: false }] })
    });
    const server = new McpServer({ name: 'test', version: '0.0.0' });
    registerStackTools(server, client, false);

    const result = await callTool(server, 'get_stack_env', { environmentId: 5, stackName: 'my app' });
    expect(client.get).toHaveBeenCalledWith('/api/stacks/my%20app/env', { env: 5 });
    expect(result.content[0].text).toContain('FOO');
  });

  describe('set_stack_secret', () => {
    // Dockhand replaces the whole stored set on PUT, so anything not re-sent is deleted.
    const existing = {
      variables: [
        { key: 'API_KEY', value: '***', isSecret: true },
        { key: 'LOG_LEVEL', value: 'info', isSecret: false }
      ]
    };

    function setup(get = vi.fn().mockResolvedValue(existing)) {
      const client = makeClient({ get, put: vi.fn().mockResolvedValue({ success: true }) });
      const server = new McpServer({ name: 'test', version: '0.0.0' });
      registerStackTools(server, client, false);
      return { client, server };
    }

    const call = (server: McpServer, args: Record<string, unknown>) =>
      callTool(server, 'set_stack_secret', { environmentId: 5, stackName: 'my-app', ...args });

    const sent = (client: DockhandClient) =>
      (vi.mocked(client.put).mock.calls[0][1] as { variables: unknown[] }).variables;

    it('keeps the variables that were not passed', async () => {
      const { client, server } = setup();
      await call(server, { variables: [{ key: 'DB_PASSWORD', value: 'new', isSecret: true }] });
      expect(client.get).toHaveBeenCalledWith('/api/stacks/my-app/env', { env: 5 });
      expect(client.put).toHaveBeenCalledWith('/api/stacks/my-app/env', expect.anything(), { env: 5 });
      expect(sent(client)).toEqual([...existing.variables, { key: 'DB_PASSWORD', value: 'new', isSecret: true }]);
    });

    it('keeps a secret marked as secret when isSecret is omitted', async () => {
      const { client, server } = setup();
      await call(server, { variables: [{ key: 'API_KEY', value: '***' }] });
      expect(sent(client)).toContainEqual({ key: 'API_KEY', value: '***', isSecret: true });
    });

    it('removes only the keys named in remove', async () => {
      const { client, server } = setup();
      await call(server, { remove: ['API_KEY'] });
      expect(sent(client)).toEqual([existing.variables[1]]);
    });

    it('rejects "***" for a secret that does not exist, without writing', async () => {
      const { client, server } = setup();
      const result = await call(server, { variables: [{ key: 'NOPE', value: '***', isSecret: true }] });
      expect(result.isError).toBe(true);
      expect(client.put).not.toHaveBeenCalled();
    });

    it('does not write when the current variables cannot be read', async () => {
      const { client, server } = setup(vi.fn().mockRejectedValue(new Error('unreachable')));
      const result = await call(server, { variables: [{ key: 'A', value: 'b', isSecret: true }] });
      expect(result.isError).toBe(true);
      expect(client.put).not.toHaveBeenCalled();
    });
  });

  it('omits set_stack_secret when readonly but keeps get_stack_env', () => {
    const server = new McpServer({ name: 'test', version: '0.0.0' });
    registerStackTools(server, makeClient(), true);
    expect(hasTool(server, 'set_stack_secret')).toBe(false);
    expect(hasTool(server, 'get_stack_env')).toBe(true);
  });

  it('get_stack_env_file passes environmentId and encodes stack name', async () => {
    const client = makeClient({ get: vi.fn().mockResolvedValue({ content: 'FOO=bar\n' }) });
    const server = new McpServer({ name: 'test', version: '0.0.0' });
    registerStackTools(server, client, false);

    const result = await callTool(server, 'get_stack_env_file', { environmentId: 5, stackName: 'my app' });
    expect(client.get).toHaveBeenCalledWith('/api/stacks/my%20app/env/raw', { env: 5 });
    expect(result.content[0].text).toContain('FOO=bar');
  });

  it('set_stack_env_file puts raw content and encodes stack name', async () => {
    const client = makeClient({ put: vi.fn().mockResolvedValue({ success: true }) });
    const server = new McpServer({ name: 'test', version: '0.0.0' });
    registerStackTools(server, client, false);

    const result = await callTool(server, 'set_stack_env_file', {
      environmentId: 5,
      stackName: 'my-app',
      content: 'FOO=bar\n'
    });
    expect(client.put).toHaveBeenCalledWith('/api/stacks/my-app/env/raw', { content: 'FOO=bar\n' }, { env: 5 });
    expect(result.content[0].text).toContain('success');
  });

  it('omits set_stack_env_file when readonly but keeps get_stack_env_file', () => {
    const server = new McpServer({ name: 'test', version: '0.0.0' });
    registerStackTools(server, makeClient(), true);
    expect(hasTool(server, 'set_stack_env_file')).toBe(false);
    expect(hasTool(server, 'get_stack_env_file')).toBe(true);
  });
});

describe('stack compose and deploy history tools', () => {
  function setup(overrides: Partial<DockhandClient>, readonly = true) {
    const client = makeClient(overrides);
    const server = new McpServer({ name: 'test', version: '0.0.0' });
    registerStackTools(server, client, readonly);
    return { client, server };
  }

  it('get_stack_compose returns the whole file', async () => {
    const content = 'x'.repeat(200_000);
    const { client, server } = setup({ get: vi.fn().mockResolvedValue({ content }) });
    const result = await callTool(server, 'get_stack_compose', { environmentId: 5, stackName: 'my app' });
    expect(client.get).toHaveBeenCalledWith('/api/stacks/my%20app/compose', { env: 5 });
    expect(result.content[0].text).toContain(content);
  });

  const env = { variables: [{ key: 'TAG', value: '1', isSecret: false }], injectedSecretKeys: ['VAULT_KEY'] };

  it('validate_stack_compose validates the deployed file with the stack variables', async () => {
    const get = vi.fn(async (path: string) => (path.endsWith('/compose') ? { content: 'services: {}' } : env));
    const { client, server } = setup({
      get: get as unknown as DockhandClient['get'],
      post: vi.fn().mockResolvedValue({ findings: [] })
    });
    await callTool(server, 'validate_stack_compose', { environmentId: 5, stackName: 'web' });
    expect(client.post).toHaveBeenCalledWith(
      '/api/stacks/web/validate',
      { compose: 'services: {}', existing: true, envVars: { TAG: '1' }, providerKeys: ['VAULT_KEY'] },
      { env: 5 }
    );
  });

  it('validate_stack_compose validates a proposed file instead when one is passed', async () => {
    const { client, server } = setup({
      get: vi.fn().mockResolvedValue({ variables: [] }),
      post: vi.fn().mockResolvedValue({})
    });
    await callTool(server, 'validate_stack_compose', {
      environmentId: 5,
      stackName: 'new',
      compose: 'services: {}',
      existing: false
    });
    expect(client.get).toHaveBeenCalledTimes(1);
    expect(vi.mocked(client.post).mock.calls[0][1]).toMatchObject({ compose: 'services: {}', existing: false });
  });

  it('list_stack_deploys lists runs for the environment', async () => {
    const { client, server } = setup({ get: vi.fn().mockResolvedValue({ runs: [] }) });
    await callTool(server, 'list_stack_deploys', { environmentId: 5, stackName: 'web' });
    expect(client.get).toHaveBeenCalledWith('/api/stacks/web/deploys', { env: 5 });
  });

  it('get_stack_deploy_log returns the plain-text log as it is', async () => {
    const { client, server } = setup({ getText: vi.fn().mockResolvedValue('line 1\nline 2\n') });
    const result = await callTool(server, 'get_stack_deploy_log', { stackName: 'web', runId: 7 });
    expect(client.getText).toHaveBeenCalledWith('/api/stacks/web/deploys/7/log');
    expect(result.content[0].text).toBe('line 1\nline 2\n');
  });
});

describe('writing back masked values', () => {
  function setup(overrides: Partial<DockhandClient>) {
    const client = makeClient({ put: vi.fn().mockResolvedValue({ success: true }), ...overrides });
    const server = new McpServer({ name: 'test', version: '0.0.0' });
    registerStackTools(server, client, false);
    return { client, server };
  }
  const args = { environmentId: 5, stackName: 'web' };

  it('set_stack_env_file restores the masked values before saving', async () => {
    const { client, server } = setup({ get: vi.fn().mockResolvedValue({ content: 'DB_PASSWORD=hunter2\n' }) });
    await callTool(server, 'set_stack_env_file', { ...args, content: 'DB_PASSWORD=[REDACTED]\nTZ=UTC\n' });
    expect(client.put).toHaveBeenCalledWith(
      '/api/stacks/web/env/raw',
      { content: 'DB_PASSWORD=hunter2\nTZ=UTC\n' },
      { env: 5 }
    );
  });

  it('set_stack_secret keeps the stored value behind a placeholder', async () => {
    const stored = { key: 'DB_PASSWORD', value: 'hunter2', isSecret: false };
    const { client, server } = setup({ get: vi.fn().mockResolvedValue({ variables: [stored] }) });
    await callTool(server, 'set_stack_secret', { ...args, variables: [{ key: 'DB_PASSWORD', value: '[REDACTED]' }] });
    expect(client.put).toHaveBeenCalledWith('/api/stacks/web/env', { variables: [stored] }, { env: 5 });
  });

  it('set_stack_secret refuses a placeholder for a variable that does not exist', async () => {
    const { client, server } = setup({ get: vi.fn().mockResolvedValue({ variables: [] }) });
    const result = await callTool(server, 'set_stack_secret', {
      ...args,
      variables: [{ key: 'NEW', value: '[REDACTED]' }]
    });
    expect(result.isError).toBe(true);
    expect(client.put).not.toHaveBeenCalled();
  });
});
