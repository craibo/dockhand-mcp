// src/tools/containers.ts
import type { McpServer } from '@modelcontextprotocol/server';
import * as z from 'zod';
import type { DockhandClient } from '../dockhandClient.js';
import { toErrorResult, toTextResult } from '../toolError.js';
import { environmentIdSchema } from '../types.js';

// Labels are most of a listing's size. Only the ones naming the stack are kept.
const LISTED_LABELS = ['com.docker.compose.project', 'com.docker.compose.service'];

function slimContainer(container: { labels?: Record<string, string> }) {
  const { labels, ...rest } = container;
  if (!labels) return rest;
  return { ...rest, labels: Object.fromEntries(Object.entries(labels).filter(([key]) => LISTED_LABELS.includes(key))) };
}

const DURATION_SECONDS: Record<string, number> = { s: 1, m: 60, h: 3600, d: 86_400 };

// Dockhand hands since/until to Docker untouched, and Docker wants Unix seconds.
function toUnixSeconds(value: string | undefined): string | undefined {
  if (value === undefined || /^\d+(\.\d+)?$/.test(value)) return value;
  if (/^(\d+[smhd])+$/.test(value)) {
    const ago = [...value.matchAll(/(\d+)([smhd])/g)].reduce(
      (total, [, amount, unit]) => total + Number(amount) * DURATION_SECONDS[unit!]!,
      0
    );
    return String(Math.floor(Date.now() / 1000) - ago);
  }
  const time = /^\d{4}-\d{2}-\d{2}/.test(value) ? Date.parse(value) : NaN;
  if (Number.isNaN(time)) {
    throw new Error(`Cannot read time "${value}" — use Unix seconds, RFC3339 or a duration such as "10m"`);
  }
  return String(Math.floor(time / 1000));
}

export function registerContainerTools(server: McpServer, client: DockhandClient, readonly: boolean): void {
  server.registerTool(
    'list_containers',
    {
      description: 'List containers in a Dockhand environment. Only the compose project and service labels are included — use get_container for the rest.',
      inputSchema: z.object({
        environmentId: environmentIdSchema,
        all: z.boolean().optional().describe('Include stopped containers. Defaults to true.')
      })
    },
    async ({ environmentId, all }) => {
      try {
        const containers = await client.get<Parameters<typeof slimContainer>[0][]>('/api/containers', {
          env: environmentId,
          all
        });
        return toTextResult(containers.map(slimContainer));
      } catch (error) {
        return toErrorResult(error);
      }
    }
  );

  server.registerTool(
    'get_container',
    {
      description: 'Get full inspect details for a single container.',
      inputSchema: z.object({
        environmentId: environmentIdSchema,
        containerId: z.string().describe('Container ID or name')
      })
    },
    async ({ environmentId, containerId }) => {
      try {
        const details = await client.get(`/api/containers/${encodeURIComponent(containerId)}`, { env: environmentId });
        return toTextResult(details);
      } catch (error) {
        return toErrorResult(error);
      }
    }
  );

  server.registerTool(
    'get_container_stats',
    {
      description: 'Get a one-shot CPU, memory, network and block-IO stats snapshot for a container.',
      inputSchema: z.object({ environmentId: environmentIdSchema, containerId: z.string() })
    },
    async ({ environmentId, containerId }) => {
      try {
        const stats = await client.get(`/api/containers/${encodeURIComponent(containerId)}/stats`, {
          env: environmentId
        });
        return toTextResult(stats);
      } catch (error) {
        return toErrorResult(error);
      }
    }
  );

  server.registerTool(
    'get_container_top',
    {
      description: 'List the processes running inside a container.',
      inputSchema: z.object({ environmentId: environmentIdSchema, containerId: z.string() })
    },
    async ({ environmentId, containerId }) => {
      try {
        const processes = await client.get(`/api/containers/${encodeURIComponent(containerId)}/top`, {
          env: environmentId
        });
        return toTextResult(processes);
      } catch (error) {
        return toErrorResult(error);
      }
    }
  );

  server.registerTool(
    'get_container_logs',
    {
      description: 'Get recent logs for a container.',
      inputSchema: z.object({
        environmentId: environmentIdSchema,
        containerId: z.string(),
        tail: z.number().int().positive().optional().describe('Number of lines from the end of the logs. Defaults to 100.'),
        since: z.string().optional().describe('Only return logs since this time: Unix seconds, RFC3339, or a duration ago such as "10m" or "1h30m"'),
        until: z.string().optional().describe('Only return logs before this time, in the same formats as since')
      })
    },
    async ({ environmentId, containerId, tail, since, until }) => {
      try {
        const result = await client.get(`/api/containers/${encodeURIComponent(containerId)}/logs`, {
          env: environmentId,
          tail,
          since: toUnixSeconds(since),
          until: toUnixSeconds(until)
        });
        return toTextResult(result);
      } catch (error) {
        return toErrorResult(error);
      }
    }
  );

  if (readonly) {
    return;
  }

  server.registerTool(
    'start_container',
    {
      description: 'Start a stopped container.',
      inputSchema: z.object({ environmentId: environmentIdSchema, containerId: z.string() })
    },
    async ({ environmentId, containerId }) => {
      try {
        const result = await client.post(`/api/containers/${encodeURIComponent(containerId)}/start`, undefined, {
          env: environmentId
        });
        return toTextResult(result);
      } catch (error) {
        return toErrorResult(error);
      }
    }
  );

  server.registerTool(
    'stop_container',
    {
      description: 'Stop a running container.',
      inputSchema: z.object({ environmentId: environmentIdSchema, containerId: z.string() })
    },
    async ({ environmentId, containerId }) => {
      try {
        const result = await client.post(`/api/containers/${encodeURIComponent(containerId)}/stop`, undefined, {
          env: environmentId
        });
        return toTextResult(result);
      } catch (error) {
        return toErrorResult(error);
      }
    }
  );

  server.registerTool(
    'restart_container',
    {
      description: 'Restart a container.',
      inputSchema: z.object({ environmentId: environmentIdSchema, containerId: z.string() })
    },
    async ({ environmentId, containerId }) => {
      try {
        const result = await client.post(`/api/containers/${encodeURIComponent(containerId)}/restart`, undefined, {
          env: environmentId
        });
        return toTextResult(result);
      } catch (error) {
        return toErrorResult(error);
      }
    }
  );

  server.registerTool(
    'pause_container',
    {
      description: 'Pause all processes in a running container.',
      inputSchema: z.object({ environmentId: environmentIdSchema, containerId: z.string() })
    },
    async ({ environmentId, containerId }) => {
      try {
        const result = await client.post(`/api/containers/${encodeURIComponent(containerId)}/pause`, undefined, {
          env: environmentId
        });
        return toTextResult(result);
      } catch (error) {
        return toErrorResult(error);
      }
    }
  );

  server.registerTool(
    'unpause_container',
    {
      description: 'Resume all processes in a paused container.',
      inputSchema: z.object({ environmentId: environmentIdSchema, containerId: z.string() })
    },
    async ({ environmentId, containerId }) => {
      try {
        const result = await client.post(`/api/containers/${encodeURIComponent(containerId)}/unpause`, undefined, {
          env: environmentId
        });
        return toTextResult(result);
      } catch (error) {
        return toErrorResult(error);
      }
    }
  );

  server.registerTool(
    'rename_container',
    {
      description: 'Rename a container. Also updates any auto-update schedule associated with it.',
      inputSchema: z.object({
        environmentId: environmentIdSchema,
        containerId: z.string(),
        name: z.string().min(1).describe('New container name')
      })
    },
    async ({ environmentId, containerId, name }) => {
      try {
        const result = await client.post(`/api/containers/${encodeURIComponent(containerId)}/rename`, { name }, {
          env: environmentId
        });
        return toTextResult(result);
      } catch (error) {
        return toErrorResult(error);
      }
    }
  );

  server.registerTool(
    'remove_container',
    {
      description: 'Remove (delete) a container.',
      inputSchema: z.object({
        environmentId: environmentIdSchema,
        containerId: z.string(),
        force: z.boolean().optional().describe('Force removal of a running container. Defaults to false.')
      })
    },
    async ({ environmentId, containerId, force }) => {
      try {
        const result = await client.del(`/api/containers/${encodeURIComponent(containerId)}`, {
          env: environmentId,
          force
        });
        return toTextResult(result);
      } catch (error) {
        return toErrorResult(error);
      }
    }
  );
}
