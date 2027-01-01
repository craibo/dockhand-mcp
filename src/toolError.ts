import type { CallToolResult } from '@modelcontextprotocol/server';
import { DockhandError } from './dockhandClient.js';
import { maskText, redactSecrets } from './redact.js';

export type McpToolResult = CallToolResult;

export { redactSecrets };

const MAX_RESULT_CHARS = 100_000;

// Keeps both ends: logs and job output matter most at the end, listings at the start.
function capText(text: string): string {
  if (text.length <= MAX_RESULT_CHARS) return text;
  const head = MAX_RESULT_CHARS * 0.3;
  const tail = MAX_RESULT_CHARS * 0.7;
  const omitted = text.length - head - tail;
  return `${text.slice(0, head)}\n\n[... ${omitted} characters omitted — narrow the request with filters or a smaller limit ...]\n\n${text.slice(-tail)}`;
}

// Cuts a list (top level, or the longest one inside an object) at whole entries, so what is
// returned is still valid JSON and says how much is missing. Returns undefined if there is
// no list or trimming it is not enough.
function capList(data: unknown): string | undefined {
  if (data === null || typeof data !== 'object') return undefined;
  const isList = Array.isArray(data);
  const [key, list] = isList
    ? ['items', data]
    : (Object.entries(data)
        .filter((entry): entry is [string, unknown[]] => Array.isArray(entry[1]))
        .sort((a, b) => b[1].length - a[1].length)[0] ?? []);
  if (key === undefined || list === undefined) return undefined;

  const render = (count: number) =>
    JSON.stringify(
      {
        ...(isList ? {} : data),
        [key]: list.slice(0, count),
        omitted: list.length - count,
        note: 'Entries omitted to fit the size limit — narrow the request with filters or a smaller limit.'
      },
      null,
      2
    );

  // Binary search for the most entries that fit.
  let low = 0;
  let high = list.length;
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if (render(middle).length <= MAX_RESULT_CHARS) low = middle;
    else high = middle - 1;
  }
  const result = render(low);
  return low > 0 && result.length <= MAX_RESULT_CHARS ? result : undefined;
}

export function toErrorResult(error: unknown): McpToolResult {
  let text: string;
  if (error instanceof DockhandError) {
    text = `Dockhand API error (${error.status}): ${error.message}`;
    if (error.details) {
      text += ` — ${error.details}`;
    }
  } else if (error instanceof Error) {
    text = error.message;
  } else {
    text = String(error);
  }
  return { content: [{ type: 'text', text: capText(maskText(text)) }], isError: true };
}

// Dockhand often reports a failed operation as a successful response: `success: false`,
// `status: "error"`, an `error` message, or a failure count. Jobs nest it under `result`.
function reportsFailure(data: unknown): boolean {
  if (data === null || typeof data !== 'object' || Array.isArray(data)) return false;
  const { success, status, error, summary, result } = data as Record<string, unknown>;
  return (
    success === false ||
    status === 'error' ||
    (typeof error === 'string' && error !== '') ||
    Number((summary as { failed?: unknown } | undefined)?.failed) > 0 ||
    reportsFailure(result)
  );
}

/** `full` is for file contents, which must never be cut: they get edited and written back. */
export function toTextResult(data: unknown, { full = false } = {}): McpToolResult {
  const redacted = redactSecrets(data);
  const text = JSON.stringify(redacted, null, 2);
  const fits = full || text.length <= MAX_RESULT_CHARS;
  const content = [{ type: 'text' as const, text: fits ? text : (capList(redacted) ?? capText(text)) }];
  return reportsFailure(data) ? { content, isError: true } : { content };
}

export function toLogResult(log: string): McpToolResult {
  return { content: [{ type: 'text', text: capText(maskText(log)) }] };
}
