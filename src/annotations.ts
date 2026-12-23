import type { McpServer } from '@modelcontextprotocol/server';

// Tools that change nothing. Every other tool is treated as mutating.
const READ_ONLY = /^(list_|get_|validate_)/;

// Mutating tools that only add or resume. Anything not listed here is flagged destructive,
// so a new tool is treated with caution until someone decides otherwise.
const ADDITIVE = new Set([
  'start_container',
  'unpause_container',
  'rename_container',
  'start_stack',
  'pull_image',
  'check_container_updates',
  'scan_all_vulnerabilities',
  'toggle_schedule',
  'cancel_image_pull',
  'cancel_stack_deploy',
  'cancel_stack_down',
  'cancel_stack_lifecycle',
  'cancel_container_update_check',
  'cancel_backup_run',
  'cancel_git_deploy',
  'cancel_vulnerability_scan'
]);

export function annotateTools(server: McpServer): void {
  // The SDK keeps registered tools private and has no list to iterate publicly.
  const { _registeredTools: tools } = server as unknown as {
    _registeredTools: Record<string, { annotations?: { readOnlyHint: boolean; destructiveHint?: boolean } }>;
  };
  for (const [name, tool] of Object.entries(tools)) {
    tool.annotations = READ_ONLY.test(name)
      ? { readOnlyHint: true }
      : { readOnlyHint: false, destructiveHint: !ADDITIVE.has(name) };
  }
}
