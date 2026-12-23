import { describe, it, expect, vi } from 'vitest';
import { McpServer } from '@modelcontextprotocol/server';
import { registerMonitoringTools } from '../../src/tools/monitoring.js';
import type { DockhandClient } from '../../src/dockhandClient.js';

async function run(name: string, args: Record<string, unknown>) {
  const get = vi.fn().mockResolvedValue({ ok: true });
  const client = { get } as unknown as DockhandClient;
  const server = new McpServer({ name: 'test', version: '0.0.0' });
  registerMonitoringTools(server, client);
  // @ts-expect-error accessing internal registry for direct unit testing
  await server._registeredTools[name].handler(args);
  return get;
}

describe('registerMonitoringTools', () => {
  it.each([
    ['get_disk_usage', { environmentId: 5 }, '/api/system/disk', { env: 5 }],
    ['list_container_stats', { environmentId: 5 }, '/api/containers/stats', { env: 5 }],
    ['get_dashboard_stats', {}, '/api/dashboard/stats', { env: undefined }],
    ['get_activity_stats', { environmentId: 5 }, '/api/activity/stats', { environment_id: 5 }]
  ])('%s reads %o', async (name, args, path, params) => {
    const get = await run(name, args);
    expect(get).toHaveBeenCalledWith(path, params);
  });

  it('list_activity uses the activity parameter names and limits to 100 by default', async () => {
    const get = await run('list_activity', { environmentId: 5, actions: ['die', 'oom'], containerName: 'web' });
    expect(get).toHaveBeenCalledWith('/api/activity', {
      environmentId: 5,
      containerName: 'web',
      containerId: undefined,
      actions: 'die,oom',
      fromDate: undefined,
      toDate: undefined,
      limit: 100,
      offset: undefined
    });
  });
});
