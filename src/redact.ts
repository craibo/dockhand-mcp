// Masks secrets in what Dockhand returns. It recognises secrets by the name of the setting or
// flag, and by shape (passwords in URLs, private keys). A secret under an unrelated name is not
// caught, so this reduces exposure rather than guaranteeing there is none.

export const PLACEHOLDER = '[REDACTED]';

const SECRET_WORD =
  /password|passwd|passphrase|secret|token(?!izer)|apikey|privatekey|authkey|credential|basicauth|authorization/;
const PASS_WORD = /^(pwd|pass|pgpass|requirepass|masterpass)$|(root|db|admin|user)pass$/;
// A last word that says the value is about a secret, not the secret itself.
const DESCRIPTIVE =
  /^(file|path|dir|ttl|expiry|expires|at|length|enabled|type|name|url|uri|endpoint|id|count|provider|mode)$/;
const HARMLESS_KEY = /^(public|sort|cache|primary|foreign|partition|group|restore|sandbox)$/;

function isSecretName(name: string): boolean {
  const words = name
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .split(/[^A-Za-z0-9]+/)
    .filter(Boolean)
    .map((word) => word.toLowerCase());
  const last = words.at(-1);
  if (last === undefined || DESCRIPTIVE.test(last) || words.includes('public')) return false;
  if (words.some((word) => SECRET_WORD.test(word) || PASS_WORD.test(word))) return true;
  return words.length > 1 && /^keys?$/.test(last) && !words.some((word) => HARMLESS_KEY.test(word));
}

// Values that reveal nothing: empty, a ${VARIABLE} reference without a default, a boolean,
// already masked, or for credentials the path of the file holding them.
function isHarmless(value: string, name = ''): boolean {
  const bare = value.trim().replace(/^(["'])(.*)\1?$/, '$2').replace(/["']$/, '');
  return (
    bare === '' ||
    bare === '***' ||
    bare === PLACEHOLDER ||
    /^\$(\{[A-Za-z_]\w*(:?\?[^}]*|:?-)?\}|[A-Za-z_]\w*)$/.test(bare) ||
    (/credential/i.test(name) && /^\/[\w./-]+$/.test(bare)) ||
    /^(true|false|null|~)$/i.test(bare)
  );
}

const PRIVATE_KEY = /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(-----END [A-Z ]*PRIVATE KEY-----|$)/g;

// Tools whose password flag is too short or generic to recognise by name.
const TOOL_FLAGS: { tool: string; flags: string }[] = [
  { tool: '(?:redis|valkey)-cli', flags: '-a|--pass' },
  { tool: 'sshpass|mongosh', flags: '-p' }
];
// mysql and friends take the password attached to the flag: -pSECRET.
const MYSQL = '(?:mysql|mariadb)(?:admin|dump|-admin|-dump)?';

// Secrets found so far in one response, so that other copies of them can be masked too.
type Found = Set<string>;
const MIN_COPY_LENGTH = 6;

function remember(found: Found | undefined, value: string): void {
  const bare = value.trim().replace(/^(["'])(.*)\1$/, '$2');
  if (bare.length >= MIN_COPY_LENGTH && !isHarmless(bare)) found?.add(bare);
}

/** Masks secrets embedded in free text: command lines, URLs, headers and log lines. */
export function maskText(text: string, found?: Found): string {
  const hide = (before: string, value: string) => {
    remember(found, value);
    return `${before}${PLACEHOLDER}`;
  };
  const mask = (match: string, before: string, name: string, value: string) =>
    isSecretName(name) && !isHarmless(value, name) ? hide(before, value) : match;

  let masked = text;
  for (const { tool, flags } of TOOL_FLAGS) {
    // At most a dozen words between the tool and its flag, which also bounds the work.
    const pattern = new RegExp(
      `(?<![\\w-])((?:${tool})(?:[ \\t]+[^\\s;&|]+){0,12}?[ \\t]+(?:${flags})[ \\t]+)("[^"]*"|'[^']*'|[^\\s"';&|]+)`,
      'g'
    );
    masked = masked.replace(pattern, (match, before: string, value: string) =>
      isHarmless(value) ? match : hide(before, value)
    );
  }
  masked = masked.replace(
    new RegExp(`(?<![\\w-])(${MYSQL}(?:[ \\t]+[^\\s;&|]+){0,12}?[ \\t]+-p)([^\\s"';&|]+)`, 'g'),
    (match, before: string, value: string) => (isHarmless(value) ? match : hide(before, value))
  );

  // Each pattern may only start at the beginning of a word; without that, long output takes quadratic time.
  return (
    masked
      .replace(PRIVATE_KEY, PLACEHOLDER)
      // scheme://user:password@host
      .replace(/(?<![a-z0-9+.-])([a-z][a-z0-9+.-]*:\/\/[^\s:/@"']*:)([^\s/"']+)@/gi, (match, before: string, password: string) =>
        isHarmless(password) ? match : `${hide(before, password)}@`
      )
      .replace(/\b(authorization\s*[:=]\s*(?:bearer\s+|basic\s+|token\s+)?)[^\s"']+/gi, `$1${PLACEHOLDER}`)
      // NAME=value, --name=value, ?name=value
      .replace(/(?<![\w.-])((-*[A-Za-z_][\w.-]*)=)("[^"]*"|'[^']*'|[^\s"';&|]+)/g, mask)
      // --name value
      .replace(/(?<![\w-])(--?([A-Za-z][\w-]*)[ \t]+)("[^"]*"|'[^']*'|[^\s"';&|-][^\s"';&|]*)/g, mask)
  );
}

interface Segment {
  original: string;
  masked: string;
}

// `KEY=value` or `key: value`, optionally commented out, exported, a list item or quoted.
const ASSIGNMENT = /^(\s*(?:#\s*)?(?:-\s+)?(?:export\s+)?)(["']?)([A-Za-z_][\w.-]*)(["']?)(\s*(?:=|:(?=\s|$))\s*)(.*)$/;

const indentOf = (line: string) => line.length - line.trimStart().length;

// An inline YAML list such as `test: ["CMD", "redis-cli", "-a", "secret"]`, which has to be
// read as arguments. Returns undefined if the line is not one or holds nothing secret.
function maskInlineList(line: string): string | undefined {
  const match = /^(\s*(?:-\s+)?[\w.-]+:\s*)(\[.*\])(\s*)$/.exec(line);
  if (!match) return undefined;
  let items: unknown;
  try {
    items = JSON.parse(match[2]!);
  } catch {
    return undefined;
  }
  const masked = redactSecrets(items) as unknown[];
  if (JSON.stringify(masked) === JSON.stringify(items)) return undefined;
  return `${match[1]}[${masked.map((item) => JSON.stringify(item)).join(', ')}]${match[3]}`;
}

// Splits a .env or compose file into pieces that are masked as a unit (a value can span lines).
function segments(content: string): Segment[] {
  const lines = content.split('\n');
  const result: Segment[] = [];

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const ending = line.endsWith('\r') ? '\r' : '';
    const text = line.slice(0, line.length - ending.length);
    const match = ASSIGNMENT.exec(text);
    const [, prefix = '', openQuote = '', name = '', closeQuote = '', separator = '', value = ''] = match ?? [];

    if (!match || !isSecretName(name) || isHarmless(value, name)) {
      let end = i;
      if (/-----BEGIN [A-Z ]*PRIVATE KEY-----/.test(text)) {
        while (end < lines.length - 1 && !/-----END [A-Z ]*PRIVATE KEY-----/.test(lines[end]!)) end++;
      }
      const original = lines.slice(i, end + 1).join('\n');
      result.push({ original, masked: maskInlineList(original) ?? maskText(original) });
      i = end;
      continue;
    }

    // The quote may wrap the whole `KEY=value` rather than the value.
    const wrapper = openQuote && !closeQuote && value.endsWith(openQuote) ? openQuote : '';
    let end = i;
    if (/^[|>][+-]?\d*$/.test(value)) {
      while (end < lines.length - 1 && (lines[end + 1]!.trim() === '' || indentOf(lines[end + 1]!) > indentOf(line))) {
        end++;
      }
      // Blank lines after the block belong to the file, not the value.
      while (end > i && lines[end]!.trim() === '') end--;
    } else if (/^["']/.test(value) && value.indexOf(value[0]!, 1) === -1) {
      while (end < lines.length - 1 && !lines[end + 1]!.includes(value[0]!)) end++;
      end = Math.min(end + 1, lines.length - 1);
    }

    result.push({
      original: lines.slice(i, end + 1).join('\n'),
      masked: `${prefix}${openQuote}${name}${closeQuote}${separator}${PLACEHOLDER}${wrapper}${ending}`
    });
    i = end;
  }
  return result;
}

export function maskFile(content: string): string {
  return segments(content)
    .map((segment) => segment.masked)
    .join('\n');
}

/** Puts the current values back behind placeholders in an edited copy of a masked file. */
export function restoreFile(edited: string, current: string): string {
  const originals = new Map<string, string[]>();
  for (const { original, masked } of segments(current)) {
    originals.set(masked, [...(originals.get(masked) ?? []), original]);
  }
  const lines = edited.split('\n');

  return lines
    .map((line, index) => {
      if (!line.includes(PLACEHOLDER)) return line;
      const matches = originals.get(line) ?? [];
      const position = lines.slice(0, index).filter((other) => other === line).length;
      const ambiguous = new Set(matches).size > 1 && lines.filter((other) => other === line).length !== matches.length;
      if (matches[position] === undefined || ambiguous) {
        const label = line.split(/[=:]/)[0]!.trim();
        throw new Error(
          `Nothing was saved: the masked value for "${label}" cannot be matched to the current file. Pass the real value, or leave that line exactly as it was read.`
        );
      }
      return matches[position];
    })
    .join('\n');
}

const REDACTED_KEYS = new Set(['resolvedSecrets']);
const FILE_KEYS = new Set(['content', 'composeContent', 'envContent', 'additionalContent', 'rawContent']);
// Container inspect output carries env as ["KEY=value", ...]. Key names alone can't tell
// which values are sensitive (e.g. DATABASE_URL embeds a password), so every value is masked.
const ENV_ARRAY_KEYS = new Set(['Env']);

function maskEnvEntry(entry: unknown, found: Found): unknown {
  if (typeof entry !== 'string') return walk(entry, found);
  const eq = entry.indexOf('=');
  if (eq === -1) return entry;
  const name = entry.slice(0, eq);
  // Every value is hidden, but only secret ones are worth hunting for elsewhere.
  if (isSecretName(name)) remember(found, entry.slice(eq + 1));
  else maskText(entry.slice(eq + 1), found);
  return `${name}=${PLACEHOLDER}`;
}

// Whether the argument before this one says that it is a password.
function followsSecretFlag(args: unknown[], index: number): boolean {
  const flag = args[index - 1];
  if (typeof flag !== 'string' || !/^--?[\w-]+$/.test(flag)) return false;
  if (isSecretName(flag)) return true;
  const earlier = args.slice(0, index - 1).filter((arg): arg is string => typeof arg === 'string');
  return TOOL_FLAGS.some(
    ({ tool, flags }) =>
      new RegExp(`^(?:${flags})$`).test(flag) && earlier.some((arg) => new RegExp(`(?:^|/)(?:${tool})$`).test(arg))
  );
}

function walkEntry(key: string, value: unknown, found: Found): unknown {
  if (REDACTED_KEYS.has(key)) return PLACEHOLDER;
  if (ENV_ARRAY_KEYS.has(key) && Array.isArray(value)) return value.map((entry) => maskEnvEntry(entry, found));
  if (typeof value === 'string') {
    if (FILE_KEYS.has(key)) return maskFile(value);
    if (isSecretName(key) && !isHarmless(value, key)) {
      remember(found, value);
      return PLACEHOLDER;
    }
  }
  return walk(value, found);
}

function walk(data: unknown, found: Found): unknown {
  if (typeof data === 'string') return maskText(data, found);
  if (Array.isArray(data)) {
    return data.map((item, index) => {
      // A command split into arguments: ["--password", "value"].
      if (typeof item === 'string' && followsSecretFlag(data, index) && !isHarmless(item)) {
        remember(found, item);
        return PLACEHOLDER;
      }
      return walk(item, found);
    });
  }
  if (data === null || typeof data !== 'object') return data;

  const result = Object.fromEntries(Object.entries(data).map(([key, value]) => [key, walkEntry(key, value, found)]));
  // Stack variables come as { key: "DB_PASSWORD", value: "..." }.
  const { key, value } = data as { key?: unknown; value?: unknown };
  if (typeof key === 'string' && typeof value === 'string' && isSecretName(key) && !isHarmless(value, key)) {
    remember(found, value);
    result.value = PLACEHOLDER;
  }
  return result;
}

// Masks every remaining copy of a secret. File contents are left as masked line by line,
// because changing them here would break restoring them on write.
function scrub(data: unknown, found: Found, key = ''): unknown {
  if (typeof data === 'string') {
    if (FILE_KEYS.has(key)) return data;
    return [...found].reduce((text, secret) => text.split(secret).join(PLACEHOLDER), data);
  }
  if (Array.isArray(data)) return data.map((item) => scrub(item, found));
  if (data === null || typeof data !== 'object') return data;
  return Object.fromEntries(Object.entries(data).map(([k, v]) => [k, scrub(v, found, k)]));
}

export function redactSecrets(data: unknown): unknown {
  const found: Found = new Set();
  const masked = walk(data, found);
  return found.size === 0 ? masked : scrub(masked, found);
}
