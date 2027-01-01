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
const HARMLESS_KEY = /^(public|sort|cache|primary|foreign|partition|group|restore)$/;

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

/** Masks secrets embedded in free text: command lines, URLs, headers and log lines. */
export function maskText(text: string): string {
  const mask = (match: string, before: string, name: string, value: string) =>
    isSecretName(name) && !isHarmless(value, name) ? `${before}${PLACEHOLDER}` : match;

  // Each pattern may only start at the beginning of a word; without that, long output takes quadratic time.
  return (
    text
      .replace(PRIVATE_KEY, PLACEHOLDER)
      // scheme://user:password@host
      .replace(/(?<![a-z0-9+.-])([a-z][a-z0-9+.-]*:\/\/[^\s:/@"']*:)([^\s/"']+)@/gi, (match, before: string, password: string) =>
        isHarmless(password) ? match : `${before}${PLACEHOLDER}@`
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
      result.push({ original, masked: maskText(original) });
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

function maskEnvEntry(entry: unknown): unknown {
  if (typeof entry !== 'string') return redactSecrets(entry);
  const eq = entry.indexOf('=');
  return eq === -1 ? entry : `${entry.slice(0, eq)}=${PLACEHOLDER}`;
}

function redactValue(key: string, value: unknown): unknown {
  if (REDACTED_KEYS.has(key)) return PLACEHOLDER;
  if (ENV_ARRAY_KEYS.has(key) && Array.isArray(value)) return value.map(maskEnvEntry);
  if (typeof value === 'string') {
    if (FILE_KEYS.has(key)) return maskFile(value);
    if (isSecretName(key) && !isHarmless(value, key)) return PLACEHOLDER;
  }
  return redactSecrets(value);
}

export function redactSecrets(data: unknown): unknown {
  if (typeof data === 'string') return maskText(data);
  if (Array.isArray(data)) {
    return data.map((item, index) => {
      // A command split into arguments: ["--password", "value"].
      const flag: unknown = data[index - 1];
      const followsSecretFlag =
        typeof item === 'string' && typeof flag === 'string' && /^--?[\w-]+$/.test(flag) && isSecretName(flag);
      return followsSecretFlag && !isHarmless(item, flag as string) ? PLACEHOLDER : redactSecrets(item);
    });
  }
  if (data === null || typeof data !== 'object') return data;

  const result = Object.fromEntries(Object.entries(data).map(([key, value]) => [key, redactValue(key, value)]));
  // Stack variables come as { key: "DB_PASSWORD", value: "..." }.
  const { key, value } = data as { key?: unknown; value?: unknown };
  if (typeof key === 'string' && typeof value === 'string' && isSecretName(key) && !isHarmless(value, key)) {
    result.value = PLACEHOLDER;
  }
  return result;
}
