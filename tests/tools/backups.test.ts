// tests/tools/backups.test.ts
import { describe, it, expect, vi } from 'vitest';
import { McpServer } from '@modelcontextprotocol/server';
import { registerBackupTools } from '../../src/tools/backups.js';
import type { DockhandClient } from '../../src/dockhandClient.js';

function makeClient(overrides: Partial<DockhandClient> = {}): DockhandClient {
  return { get: vi.fn(), post: vi.fn(), postJob: vi.fn(), del: vi.fn(), ...overrides };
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

describe('registerBackupTools — read-only tools', () => {
  it('list_backup_configs passes optional type/target/environmentId filters', async () => {
    const client = makeClient({ get: vi.fn().mockResolvedValue([{ id: 1 }]) });
    const server = new McpServer({ name: 'test', version: '0.0.0' });
    registerBackupTools(server, client, false);

    await callTool(server, 'list_backup_configs', { type: 'stack', target: 'media', environmentId: 1 });
    expect(client.get).toHaveBeenCalledWith('/api/backup/configs', { type: 'stack', target: 'media', env: 1 });
  });

  it('list_backup_configs works with no filters', async () => {
    const client = makeClient({ get: vi.fn().mockResolvedValue([]) });
    const server = new McpServer({ name: 'test', version: '0.0.0' });
    registerBackupTools(server, client, false);

    await callTool(server, 'list_backup_configs', {});
    expect(client.get).toHaveBeenCalledWith('/api/backup/configs', { type: undefined, target: undefined, env: undefined });
  });

  it('list_snapshots passes optional configId', async () => {
    const client = makeClient({ get: vi.fn().mockResolvedValue([{ id: 'snap1' }]) });
    const server = new McpServer({ name: 'test', version: '0.0.0' });
    registerBackupTools(server, client, false);

    await callTool(server, 'list_snapshots', { configId: 5 });
    expect(client.get).toHaveBeenCalledWith('/api/backup/snapshots', { configId: 5 });
  });
});

describe('registerBackupTools — mutating tools when readonly=false', () => {
  it('registers run_backup_config', () => {
    const server = new McpServer({ name: 'test', version: '0.0.0' });
    registerBackupTools(server, makeClient(), false);
    expect(hasTool(server, 'run_backup_config')).toBe(true);
  });

  it('run_backup_config posts to the run endpoint via postJob', async () => {
    const client = makeClient({ postJob: vi.fn().mockResolvedValue({ jobId: 'job-1' }) });
    const server = new McpServer({ name: 'test', version: '0.0.0' });
    registerBackupTools(server, client, false);

    const result = await callTool(server, 'run_backup_config', { configId: 5 });
    expect(client.postJob).toHaveBeenCalledWith('/api/backup/configs/5/run');
    expect(result.content[0].text).toContain('job-1');
  });

  it('registers status and cancel tools for run_backup_config', () => {
    const server = new McpServer({ name: 'test', version: '0.0.0' });
    registerBackupTools(server, makeClient(), false);
    expect(hasTool(server, 'get_backup_run_status')).toBe(true);
    expect(hasTool(server, 'cancel_backup_run')).toBe(true);
  });

  it('get_backup_run_status calls client.get on the jobs endpoint', async () => {
    const client = makeClient({ get: vi.fn().mockResolvedValue({ status: 'done' }) });
    const server = new McpServer({ name: 'test', version: '0.0.0' });
    registerBackupTools(server, client, false);

    await callTool(server, 'get_backup_run_status', { jobId: 'job-1' });
    expect(client.get).toHaveBeenCalledWith('/api/jobs/job-1');
  });
});

describe('registerBackupTools — readonly=true', () => {
  it('does not register run_backup_config but keeps read tools', () => {
    const server = new McpServer({ name: 'test', version: '0.0.0' });
    registerBackupTools(server, makeClient(), true);
    expect(hasTool(server, 'run_backup_config')).toBe(false);
    expect(hasTool(server, 'list_backup_configs')).toBe(true);
    expect(hasTool(server, 'list_snapshots')).toBe(true);
  });

  it('keeps get_backup_run_status but omits cancel_backup_run when readonly', () => {
    const server = new McpServer({ name: 'test', version: '0.0.0' });
    registerBackupTools(server, makeClient(), true);
    expect(hasTool(server, 'get_backup_run_status')).toBe(true);
    expect(hasTool(server, 'cancel_backup_run')).toBe(false);
  });
});

describe('cancel_backup_run', () => {
  it('uses the backup stop endpoint, which takes the config ID', async () => {
    const client = { post: vi.fn().mockResolvedValue({ success: true, stopped: true }) } as unknown as DockhandClient;
    const server = new McpServer({ name: 'test', version: '0.0.0' });
    registerBackupTools(server, client, false);
    // @ts-expect-error accessing internal registry for direct unit testing
    await server._registeredTools['cancel_backup_run'].handler({ configId: 3 });
    expect(client.post).toHaveBeenCalledWith('/api/backup/configs/3/stop');
  });
});

describe('list_snapshots', () => {
  async function run(args: Record<string, unknown>) {
    const client = { get: vi.fn().mockResolvedValue([]) } as unknown as DockhandClient;
    const server = new McpServer({ name: 'test', version: '0.0.0' });
    registerBackupTools(server, client, true);
    // @ts-expect-error accessing internal registry for direct unit testing
    const result = await server._registeredTools['list_snapshots'].handler(args);
    return { client, result };
  }

  it('can list by destination', async () => {
    const { client } = await run({ destinationId: 2 });
    expect(client.get).toHaveBeenCalledWith('/api/backup/snapshots', { configId: undefined, destinationId: 2 });
  });

  it('asks for a config or destination instead of sending a request Dockhand rejects', async () => {
    const { client, result } = await run({});
    expect(result.isError).toBe(true);
    expect(client.get).not.toHaveBeenCalled();
  });
});
