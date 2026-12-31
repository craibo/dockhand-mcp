import { describe, it, expect } from 'vitest';
import { toErrorResult, toTextResult, redactSecrets } from '../src/toolError.js';
import { DockhandError } from '../src/dockhandClient.js';

describe('toErrorResult', () => {
  it('formats a DockhandError with details', () => {
    const result = toErrorResult(new DockhandError(403, 'Permission denied', 'missing containers:start'));
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toBe('Dockhand API error (403): Permission denied — missing containers:start');
  });

  it('formats a DockhandError without details', () => {
    const result = toErrorResult(new DockhandError(404, 'Container not found'));
    expect(result.content[0].text).toBe('Dockhand API error (404): Container not found');
  });

  it('formats a generic Error', () => {
    const result = toErrorResult(new Error('boom'));
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toBe('boom');
  });

  it('formats a non-Error thrown value', () => {
    const result = toErrorResult('plain string failure');
    expect(result.content[0].text).toBe('plain string failure');
  });
});

describe('toTextResult', () => {
  it('JSON-stringifies the payload', () => {
    const result = toTextResult({ success: true, id: 'abc' });
    expect(result.isError).toBeUndefined();
    expect(result.content).toEqual([{ type: 'text', text: JSON.stringify({ success: true, id: 'abc' }, null, 2) }]);
  });

  it('redacts resolvedSecrets before serializing', () => {
    const result = toTextResult({
      success: true,
      command: 'docker compose up',
      resolvedSecrets: ['sk-live-abc123', 'db-password-xyz']
    });
    expect(result.content[0].text).not.toContain('sk-live-abc123');
    expect(result.content[0].text).not.toContain('db-password-xyz');
    expect(result.content[0].text).toContain('[REDACTED]');
    expect(JSON.parse(result.content[0].text)).toEqual({
      success: true,
      command: 'docker compose up',
      resolvedSecrets: '[REDACTED]'
    });
  });
});

describe('redactSecrets', () => {
  it('replaces a top-level resolvedSecrets array with a placeholder', () => {
    const input = { success: true, resolvedSecrets: ['sk-abc123', 'db-pass'] };
    expect(redactSecrets(input)).toEqual({ success: true, resolvedSecrets: '[REDACTED]' });
  });

  it('replaces a nested resolvedSecrets field regardless of depth', () => {
    const input = {
      id: 'job-1',
      result: {
        success: true,
        output: 'deploy log',
        resolvedSecrets: ['sk-abc123']
      }
    };
    expect(redactSecrets(input)).toEqual({
      id: 'job-1',
      result: {
        success: true,
        output: 'deploy log',
        resolvedSecrets: '[REDACTED]'
      }
    });
  });

  it('redacts resolvedSecrets inside array elements', () => {
    const input = {
      jobs: [
        { id: 1, resolvedSecrets: ['a'] },
        { id: 2, resolvedSecrets: ['b'] }
      ]
    };
    expect(redactSecrets(input)).toEqual({
      jobs: [
        { id: 1, resolvedSecrets: '[REDACTED]' },
        { id: 2, resolvedSecrets: '[REDACTED]' }
      ]
    });
  });

  it('leaves payloads with no denylisted keys unchanged', () => {
    const input = { success: true, id: 'abc', nested: { count: 3 } };
    expect(redactSecrets(input)).toEqual({ success: true, id: 'abc', nested: { count: 3 } });
  });

  it('does not redact keys that merely contain "secret" but are not denylisted', () => {
    const input = { secretCount: 3, hasSecretConfig: true };
    expect(redactSecrets(input)).toEqual({ secretCount: 3, hasSecretConfig: true });
  });

  it('masks the value of every KEY=value entry in a container Env array', () => {
    const input = {
      Id: 'c1',
      Config: { Env: ['DB_PASSWORD=hunter2', 'AWS_ACCESS_KEY_ID=AKIAEXAMPLE', 'DATABASE_URL=mysql://u:p@h/db', 'EMPTY=', 'NOEQUALS'] }
    };
    const result = redactSecrets(input) as typeof input;
    expect(result.Config.Env).toEqual([
      'DB_PASSWORD=[REDACTED]',
      'AWS_ACCESS_KEY_ID=[REDACTED]',
      'DATABASE_URL=[REDACTED]',
      'EMPTY=[REDACTED]',
      'NOEQUALS'
    ]);
    expect(JSON.stringify(result)).not.toMatch(/hunter2|AKIAEXAMPLE|u:p@h/);
  });

  it('redacts Env arrays at any depth, including inside arrays', () => {
    const input = [{ Config: { Env: ['A=secret'] } }];
    expect(redactSecrets(input)).toEqual([{ Config: { Env: ['A=[REDACTED]'] } }]);
  });

  it('handles primitives and null without throwing', () => {
    expect(redactSecrets('a string')).toBe('a string');
    expect(redactSecrets(42)).toBe(42);
    expect(redactSecrets(null)).toBe(null);
    expect(redactSecrets(undefined)).toBe(undefined);
  });
});

describe('output size limit', () => {
  const big = `START${'x'.repeat(300_000)}END`;

  it('cuts the middle out of oversized results and says so', () => {
    const text = (toTextResult(big).content[0] as { text: string }).text;
    expect(text.length).toBeLessThan(101_000);
    expect(text).toContain('START');
    expect(text).toContain('END');
    expect(text).toMatch(/\d+ characters omitted/);
  });

  it('caps oversized error messages too', () => {
    const text = (toErrorResult(new Error(big)).content[0] as { text: string }).text;
    expect(text.length).toBeLessThan(101_000);
  });
});

describe('output size limit on lists', () => {
  const entries = Array.from({ length: 500 }, (_, i) => ({ id: i, blob: 'x'.repeat(1_000) }));
  const parse = (data: unknown) => {
    const { text } = toTextResult(data).content[0] as { text: string };
    expect(text.length).toBeLessThanOrEqual(100_000);
    return JSON.parse(text);
  };

  it('drops whole entries, stays valid JSON and counts what is missing', () => {
    const result = parse(entries);
    expect(result.items.length).toBeGreaterThan(50);
    expect(result.items.length + result.omitted).toBe(500);
    expect(result.items[0]).toEqual(entries[0]);
    expect(result.note).toContain('omitted');
  });

  it('does the same for a list inside an object', () => {
    const result = parse({ total: 500, events: entries });
    expect(result.total).toBe(500);
    expect(result.events.length + result.omitted).toBe(500);
  });
});

describe('failures reported inside a successful response', () => {
  it.each([
    ['a failed operation', { success: false, error: 'compose failed' }],
    ['a failed image pull job', { status: 'done', result: { status: 'error', error: 'not found' } }],
    ['a failed deploy job', { status: 'done', result: { success: false } }],
    ['a job that errored', { status: 'error', lines: [] }],
    ['an error body', { error: 'repository is locked' }],
    ['a partly failed batch', { success: true, summary: { total: 2, success: 1, failed: 1 } }]
  ])('flags %s as an error and keeps the detail', (_label, data) => {
    const result = toTextResult(data);
    expect(result.isError).toBe(true);
    expect(JSON.parse((result.content[0] as { text: string }).text)).toEqual(data);
  });

  it.each([
    ['a running job', { status: 'running', result: null }],
    ['a successful job', { status: 'done', result: { success: true } }],
    ['a clean batch', { success: true, summary: { failed: 0 } }],
    ['a list', [{ status: 'error' }]],
    ['an empty error field', { error: null }]
  ])('does not flag %s', (_label, data) => {
    expect(toTextResult(data).isError).toBeUndefined();
  });
});
