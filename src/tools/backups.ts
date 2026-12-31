// src/tools/backups.ts
import type { McpServer } from '@modelcontextprotocol/server';
import * as z from 'zod';
import type { DockhandClient } from '../dockhandClient.js';
import { toErrorResult, toTextResult } from '../toolError.js';
import { environmentIdSchema } from '../types.js';
import { registerJobStatusTool } from '../jobStatus.js';

export function registerBackupTools(server: McpServer, client: DockhandClient, readonly: boolean): void {
  server.registerTool(
    'list_backup_configs',
    {
      description: 'List configured backups (stack or volume backup jobs) in Dockhand.',
      inputSchema: z.object({
        type: z.string().optional().describe('Filter by backup type, e.g. "stack" or "volume"'),
        target: z.string().optional().describe('Filter by target name (stack or volume name)'),
        environmentId: environmentIdSchema.optional()
      })
    },
    async ({ type, target, environmentId }) => {
      try {
        const configs = await client.get('/api/backup/configs', { type, target, env: environmentId });
        return toTextResult(configs);
      } catch (error) {
        return toErrorResult(error);
      }
    }
  );

  server.registerTool(
    'list_snapshots',
    {
      description: 'List backup snapshots for a backup config or a destination. Pass one of configId or destinationId.',
      inputSchema: z.object({
        configId: z.number().int().positive().optional().describe('Backup config ID, from list_backup_configs'),
        destinationId: z.number().int().positive().optional().describe('Backup destination ID, shown on each backup config')
      })
    },
    async ({ configId, destinationId }) => {
      try {
        if (configId === undefined && destinationId === undefined) {
          throw new Error('Pass configId or destinationId');
        }
        const snapshots = await client.get('/api/backup/snapshots', { configId, destinationId });
        return toTextResult(snapshots);
      } catch (error) {
        return toErrorResult(error);
      }
    }
  );

  registerJobStatusTool(server, client, 'get_backup_run_status', 'Check the status of a backup run started by run_backup_config.');

  if (readonly) {
    return;
  }

  server.registerTool(
    'run_backup_config',
    {
      description: 'Manually trigger a backup config to run now. Returns immediately with a jobId — call get_backup_run_status with that jobId to check progress, and cancel_backup_run to abort.',
      inputSchema: z.object({
        configId: z.number().int().positive().describe('Backup config ID, from list_backup_configs')
      })
    },
    async ({ configId }) => {
      try {
        const result = await client.postJob(`/api/backup/configs/${configId}/run`);
        return toTextResult(result);
      } catch (error) {
        return toErrorResult(error);
      }
    }
  );
  server.registerTool(
    'cancel_backup_run',
    {
      description: 'Stop the backup that is currently running for a backup config.',
      inputSchema: z.object({
        configId: z.number().int().positive().describe('Backup config ID, from list_backup_configs')
      })
    },
    async ({ configId }) => {
      try {
        return toTextResult(await client.post(`/api/backup/configs/${configId}/stop`));
      } catch (error) {
        return toErrorResult(error);
      }
    }
  );
}
