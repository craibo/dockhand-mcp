import type { McpServer } from '@modelcontextprotocol/server';
import * as z from 'zod';
import type { DockhandClient } from '../dockhandClient.js';
import { PLACEHOLDER, restoreFile } from '../redact.js';
import { toErrorResult, toLogResult, toTextResult } from '../toolError.js';
import { environmentIdSchema } from '../types.js';
import { registerJobStatusTool } from '../jobStatus.js';

interface StackVariable {
  key: string;
  value: string;
  isSecret?: boolean;
}

export function registerStackTools(server: McpServer, client: DockhandClient, readonly: boolean): void {
  server.registerTool(
    'list_stacks',
    {
      description: 'List Compose stacks in a Dockhand environment.',
      inputSchema: z.object({ environmentId: environmentIdSchema })
    },
    async ({ environmentId }) => {
      try {
        const stacks = await client.get('/api/stacks', { env: environmentId });
        return toTextResult(stacks);
      } catch (error) {
        return toErrorResult(error);
      }
    }
  );

  registerJobStatusTool(server, client, 'get_stack_deploy_status', 'Check the status of a stack deploy started by deploy_stack.');
  registerJobStatusTool(server, client, 'get_stack_down_status', 'Check the status of a stack down started by down_stack.');
  registerJobStatusTool(
    server,
    client,
    'get_stack_lifecycle_status',
    'Check the status of a stack start, stop or restart started by start_stack, stop_stack or restart_stack.'
  );

  server.registerTool(
    'get_stack_env',
    {
      description: 'Get all environment variables for a stack (merged view of the .env file and stored secrets). Secret values are masked as "***" and are never returned in plain text.',
      inputSchema: z.object({
        environmentId: environmentIdSchema,
        stackName: z.string()
      })
    },
    async ({ environmentId, stackName }) => {
      try {
        const result = await client.get(`/api/stacks/${encodeURIComponent(stackName)}/env`, { env: environmentId });
        return toTextResult(result);
      } catch (error) {
        return toErrorResult(error);
      }
    }
  );

  server.registerTool(
    'get_stack_env_file',
    {
      description: 'Get the raw .env file content for a stack, as-is (comments and formatting preserved). Values that look like secrets show as "[REDACTED]"; set_stack_env_file restores them if the line is left unchanged.',
      inputSchema: z.object({
        environmentId: environmentIdSchema,
        stackName: z.string()
      })
    },
    async ({ environmentId, stackName }) => {
      try {
        const result = await client.get(`/api/stacks/${encodeURIComponent(stackName)}/env/raw`, { env: environmentId });
        return toTextResult(result, { full: true });
      } catch (error) {
        return toErrorResult(error);
      }
    }
  );

  server.registerTool(
    'get_stack_compose',
    {
      description:
        'Get the compose file of a stack and its resolved paths. Values that look like secrets show as "[REDACTED]". A secret under an unrelated name is not caught.',
      inputSchema: z.object({ environmentId: environmentIdSchema, stackName: z.string() })
    },
    async ({ environmentId, stackName }) => {
      try {
        const result = await client.get(`/api/stacks/${encodeURIComponent(stackName)}/compose`, { env: environmentId });
        return toTextResult(result, { full: true });
      } catch (error) {
        return toErrorResult(error);
      }
    }
  );

  server.registerTool(
    'validate_stack_compose',
    {
      description:
        'Lint a compose file before deploying: syntax, plus clashes with running containers, ports and so on. Changes nothing. Uses the stack\'s stored variables.',
      inputSchema: z.object({
        environmentId: environmentIdSchema,
        stackName: z.string(),
        compose: z.string().optional().describe('Proposed compose file content. Omit to validate the stack\'s current file.'),
        existing: z.boolean().optional().describe('Set false for a stack that does not exist yet. Defaults to true.')
      })
    },
    async ({ environmentId, stackName, compose, existing = true }) => {
      try {
        const base = `/api/stacks/${encodeURIComponent(stackName)}`;
        const content =
          compose ?? (await client.get<{ content: string }>(`${base}/compose`, { env: environmentId })).content;
        const env = await client.get<{ variables: StackVariable[]; injectedSecretKeys?: string[] }>(`${base}/env`, {
          env: environmentId
        });
        // Secret values arrive masked, which is enough: the linter only needs to know they are set.
        const result = await client.post(
          `${base}/validate`,
          {
            compose: content,
            existing,
            envVars: Object.fromEntries(env.variables.map(({ key, value }) => [key, value])),
            providerKeys: env.injectedSecretKeys
          },
          { env: environmentId }
        );
        return toTextResult(result);
      } catch (error) {
        return toErrorResult(error);
      }
    }
  );

  server.registerTool(
    'list_stack_deploys',
    {
      description: 'List recorded deploy runs for a stack, with status and error message.',
      inputSchema: z.object({ environmentId: environmentIdSchema, stackName: z.string() })
    },
    async ({ environmentId, stackName }) => {
      try {
        const result = await client.get(`/api/stacks/${encodeURIComponent(stackName)}/deploys`, { env: environmentId });
        return toTextResult(result);
      } catch (error) {
        return toErrorResult(error);
      }
    }
  );

  server.registerTool(
    'get_stack_deploy_log',
    {
      description: 'Get the log of one deploy run.',
      inputSchema: z.object({
        stackName: z.string(),
        runId: z.number().int().positive().describe('Run ID, from list_stack_deploys')
      })
    },
    async ({ stackName, runId }) => {
      try {
        return toLogResult(await client.getText(`/api/stacks/${encodeURIComponent(stackName)}/deploys/${runId}/log`));
      } catch (error) {
        return toErrorResult(error);
      }
    }
  );

  if (readonly) {
    return;
  }

  server.registerTool(
    'deploy_stack',
    {
      description: 'Deploy (up) a Compose stack. Returns immediately with a jobId — call get_stack_deploy_status with that jobId to check progress.',
      inputSchema: z.object({
        environmentId: environmentIdSchema,
        stackName: z.string(),
        pull: z.boolean().optional().describe('Pull images before deploying. Defaults to false.'),
        build: z.boolean().optional().describe('Build images before deploying. Defaults to false.'),
        forceRecreate: z.boolean().optional().describe('Force recreation of containers. Defaults to false.')
      })
    },
    async ({ environmentId, stackName, pull, build, forceRecreate }) => {
      try {
        const result = await client.postJob(
          `/api/stacks/${encodeURIComponent(stackName)}/deploy`,
          { pull, build, forceRecreate },
          { env: environmentId }
        );
        return toTextResult(result);
      } catch (error) {
        return toErrorResult(error);
      }
    }
  );

  server.registerTool(
    'down_stack',
    {
      description: 'Take a Compose stack down (docker compose down) — stops AND removes its containers, keeping compose files. Use stop_stack to stop containers without removing them. Returns immediately with a jobId — call get_stack_down_status with that jobId to check progress.',
      inputSchema: z.object({
        environmentId: environmentIdSchema,
        stackName: z.string(),
        removeVolumes: z.boolean().optional().describe('Also remove named volumes declared in the stack. Defaults to false.')
      })
    },
    async ({ environmentId, stackName, removeVolumes }) => {
      try {
        const result = await client.postJob(
          `/api/stacks/${encodeURIComponent(stackName)}/down`,
          { removeVolumes },
          { env: environmentId }
        );
        return toTextResult(result);
      } catch (error) {
        return toErrorResult(error);
      }
    }
  );

  server.registerTool(
    'start_stack',
    {
      description: 'Start a stopped Compose stack. Returns immediately with a jobId — call get_stack_lifecycle_status with that jobId to check progress.',
      inputSchema: z.object({ environmentId: environmentIdSchema, stackName: z.string() })
    },
    async ({ environmentId, stackName }) => {
      try {
        const result = await client.postJob(
          `/api/stacks/${encodeURIComponent(stackName)}/start`,
          undefined,
          { env: environmentId }
        );
        return toTextResult(result);
      } catch (error) {
        return toErrorResult(error);
      }
    }
  );

  server.registerTool(
    'stop_stack',
    {
      description: 'Stop a Compose stack (docker compose stop) — containers are stopped but kept, so start_stack can resume them. Use down_stack to also remove the containers. Returns immediately with a jobId — call get_stack_lifecycle_status with that jobId to check progress.',
      inputSchema: z.object({ environmentId: environmentIdSchema, stackName: z.string() })
    },
    async ({ environmentId, stackName }) => {
      try {
        const result = await client.postJob(
          `/api/stacks/${encodeURIComponent(stackName)}/stop`,
          undefined,
          { env: environmentId }
        );
        return toTextResult(result);
      } catch (error) {
        return toErrorResult(error);
      }
    }
  );

  server.registerTool(
    'restart_stack',
    {
      description: 'Restart a Compose stack. Returns immediately with a jobId — call get_stack_lifecycle_status with that jobId to check progress.',
      inputSchema: z.object({
        environmentId: environmentIdSchema,
        stackName: z.string(),
        mode: z
          .enum(['restart', 'ordered', 'recreate'])
          .optional()
          .describe('"restart" (default) restarts in place; "ordered" stops and starts honoring depends_on order, keeping the same containers; "recreate" recreates containers (new IDs, re-pulls images).')
      })
    },
    async ({ environmentId, stackName, mode }) => {
      try {
        const result = await client.postJob(
          `/api/stacks/${encodeURIComponent(stackName)}/restart`,
          undefined,
          { env: environmentId, mode }
        );
        return toTextResult(result);
      } catch (error) {
        return toErrorResult(error);
      }
    }
  );

  server.registerTool(
    'set_stack_secret',
    {
      description: 'Add or change secret environment variables for a stack. Variables you do not pass are kept; use remove to delete some. Pass "***" as the value to keep an existing secret unchanged. For stacks that are not git-backed, non-secret variables live in the .env file — use set_stack_env_file for those.',
      inputSchema: z.object({
        environmentId: environmentIdSchema,
        stackName: z.string(),
        variables: z
          .array(
            z.object({
              key: z.string().describe('Variable name — must start with a letter or underscore, alphanumeric/underscore only'),
              value: z.string().describe('Variable value, or "***" to preserve the existing secret value'),
              isSecret: z.boolean().optional().describe('Whether this is a secret variable. Defaults to the existing setting, or false for a new variable.')
            })
          )
          .optional()
          .describe('Variables to add or change'),
        remove: z.array(z.string()).optional().describe('Names of stored variables to delete')
      })
    },
    async ({ environmentId, stackName, variables = [], remove = [] }) => {
      try {
        const path = `/api/stacks/${encodeURIComponent(stackName)}/env`;
        // Dockhand replaces every stored variable on PUT, so send the current set plus the changes.
        const current = await client.get<{ variables: StackVariable[] }>(path, { env: environmentId });
        const merged = new Map(current.variables.map((variable) => [variable.key, variable]));

        for (const change of variables) {
          const existing = merged.get(change.key);
          const isSecret = change.isSecret ?? existing?.isSecret ?? false;
          // A masked value read from get_stack_env means "unchanged": send back what is stored.
          const value = change.value === PLACEHOLDER ? existing?.value : change.value;
          if (value === undefined) {
            throw new Error(`Cannot keep the value of "${change.key}": there is no existing variable with that name`);
          }
          // "***" only means "unchanged" for a stored secret; anything else would save it literally.
          if (value === '***' && !(isSecret && existing?.isSecret)) {
            throw new Error(`Cannot keep the value of "${change.key}": there is no existing secret with that name`);
          }
          merged.set(change.key, { key: change.key, value, isSecret });
        }
        for (const key of remove) {
          merged.delete(key);
        }

        const result = await client.put(path, { variables: [...merged.values()] }, { env: environmentId });
        return toTextResult(result);
      } catch (error) {
        return toErrorResult(error);
      }
    }
  );

  server.registerTool(
    'set_stack_env_file',
    {
      description: 'Overwrite the raw .env file content for a stack. Replaces the entire file — pass the full desired content, not a partial update. Passing empty content deletes the file. Secrets read through get_stack_env_file show as "[REDACTED]": leave those lines exactly as they are to keep their current values. Never write "***" here.',
      inputSchema: z.object({
        environmentId: environmentIdSchema,
        stackName: z.string(),
        content: z.string().describe('Full .env file content, e.g. "FOO=bar\\nBAZ=qux\\n"')
      })
    },
    async ({ environmentId, stackName, content }) => {
      try {
        const path = `/api/stacks/${encodeURIComponent(stackName)}/env/raw`;
        let saved = content;
        if (content.includes(PLACEHOLDER)) {
          const current = await client.get<{ content: string }>(path, { env: environmentId });
          saved = restoreFile(content, current.content);
        }
        const result = await client.put(path, { content: saved }, { env: environmentId });
        return toTextResult(result);
      } catch (error) {
        return toErrorResult(error);
      }
    }
  );
}
