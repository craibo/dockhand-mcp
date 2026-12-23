import type { McpServer } from '@modelcontextprotocol/server';
import * as z from 'zod';
import type { DockhandClient } from '../dockhandClient.js';
import { toErrorResult, toTextResult } from '../toolError.js';
import { environmentIdSchema } from '../types.js';

export function registerMonitoringTools(server: McpServer, client: DockhandClient): void {
  const read = async (path: string, params: Parameters<DockhandClient['get']>[1]) => {
    try {
      return toTextResult(await client.get(path, params));
    } catch (error) {
      return toErrorResult(error);
    }
  };

  server.registerTool(
    'get_disk_usage',
    {
      description:
        'Docker disk usage (images, containers, volumes, build cache) for an environment. diskUsage is null if Dockhand could not collect it in time — try again later.',
      inputSchema: z.object({ environmentId: environmentIdSchema })
    },
    ({ environmentId }) => read('/api/system/disk', { env: environmentId })
  );

  server.registerTool(
    'list_container_stats',
    {
      description:
        'CPU, memory, network and block-IO snapshot for every running container in an environment. An empty list can also mean Dockhand failed to collect the stats.',
      inputSchema: z.object({ environmentId: environmentIdSchema })
    },
    ({ environmentId }) => read('/api/containers/stats', { env: environmentId })
  );

  server.registerTool(
    'get_dashboard_stats',
    {
      description: 'Summary of containers, images, volumes, stacks and metrics per environment, including whether it is online.',
      inputSchema: z.object({
        environmentId: environmentIdSchema.optional().describe('Omit for all environments')
      })
    },
    ({ environmentId }) => read('/api/dashboard/stats', { env: environmentId })
  );

  server.registerTool(
    'list_activity',
    {
      description: 'Container events (start, stop, die, oom, health changes and so on), filtered and paginated.',
      inputSchema: z.object({
        environmentId: environmentIdSchema.optional(),
        containerName: z.string().optional(),
        containerId: z.string().optional(),
        actions: z.array(z.string()).optional().describe('Event actions to include, e.g. ["die", "oom"]'),
        fromDate: z.string().optional().describe('ISO 8601'),
        toDate: z.string().optional().describe('ISO 8601'),
        limit: z.number().int().positive().max(1000).optional().describe('Defaults to 100'),
        offset: z.number().int().nonnegative().optional()
      })
    },
    ({ environmentId, containerName, containerId, actions, fromDate, toDate, limit = 100, offset }) =>
      read('/api/activity', {
        environmentId,
        containerName,
        containerId,
        actions: actions?.join(','),
        fromDate,
        toDate,
        limit,
        offset
      })
  );

  server.registerTool(
    'get_activity_stats',
    {
      description: 'Container event totals: all time, today and by action.',
      inputSchema: z.object({ environmentId: environmentIdSchema.optional() })
    },
    ({ environmentId }) => read('/api/activity/stats', { environment_id: environmentId })
  );
}
