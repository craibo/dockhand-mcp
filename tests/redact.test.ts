import { describe, it, expect } from 'vitest';
import { redactSecrets, maskFile, maskText, restoreFile } from '../src/redact.js';

const M = '[REDACTED]';

describe('maskFile on .env content', () => {
  it.each([
    'DB_PASSWORD=hunter2',
    'export API_TOKEN="abc def"',
    'PGPASSWORD=hunter2',
    'APP_KEY=base64:abcd',
    'TS_AUTHKEY=tskey-1',
    'AWS_SECRET_ACCESS_KEY=abc',
    '# OLD_SECRET=hunter2'
  ])('masks %s', (line) => {
    const masked = maskFile(line);
    expect(masked).toContain(M);
    expect(masked).not.toMatch(/hunter2|abc|tskey/);
  });

  it.each([
    'TZ=Australia/Sydney',
    'DB_PASSWORD_FILE=/run/secrets/db',
    'TOKEN_TTL=3600',
    'SECRET_KEY=${SECRET_KEY}',
    'PUBLIC_KEY=ssh-ed25519',
    'BYPASS=true',
    'DB_PASSWORD=',
    'DB_PASSWORD=${DB_PASSWORD:?required}',
    'API_TOKEN=${API_TOKEN:-}',
    'GOOGLE_APPLICATION_CREDENTIALS=/app/gcp.json',
    'restore-keys: npm-'
  ])('leaves %s alone', (line) => {
    expect(maskFile(line)).toBe(line);
  });

  it('masks a password inside a connection string', () => {
    expect(maskFile('DATABASE_URL=postgres://app:hunter2@db:5432/x')).toBe(`DATABASE_URL=postgres://app:${M}@db:5432/x`);
  });

  it('masks a quoted value that spans lines', () => {
    const masked = maskFile('PRIVATE_KEY="-----BEGIN\nabcdef\n-----END"\nTZ=UTC');
    expect(masked).toBe(`PRIVATE_KEY=${M}\nTZ=UTC`);
  });
});

describe('maskFile defaults in references', () => {
  // A fallback written into the reference is a literal secret.
  it('masks a reference that carries a default', () => {
    expect(maskFile('DB_PASSWORD=${DB_PASSWORD:-hunter2}')).toBe(`DB_PASSWORD=${M}`);
  });
});

describe('maskFile on compose content', () => {
  const compose = [
    'services:',
    '  db:',
    '    environment:',
    '      POSTGRES_PASSWORD: hunter2',
    '      - "API_KEY=abc123"',
    '      TOKEN_SECRET: |',
    '        line-one-secret',
    '        line-two-secret',
    '      TZ: UTC',
    '    command: redis-server --requirepass hunter2',
    'secrets:',
    '  db_password:',
    '    file: ./db.txt'
  ].join('\n');

  it('masks values and keeps the rest of the file', () => {
    const masked = maskFile(compose);
    expect(masked).not.toMatch(/hunter2|abc123|line-one|line-two/);
    expect(masked).toContain(`      POSTGRES_PASSWORD: ${M}`);
    expect(masked).toContain(`      - "API_KEY=${M}"`);
    expect(masked).toContain('      TZ: UTC');
    expect(masked).toContain('    file: ./db.txt');
    expect(masked).toContain('  db_password:\n');
  });
});

describe('maskText', () => {
  it.each([
    'mysqld --password=hunter2',
    'agent --token hunter2 --verbose',
    'sh -c "export API_TOKEN=hunter2 && run"',
    'curl -H "Authorization: Bearer hunter2" x',
    'redis://:hunter2@cache'
  ])('masks %s', (text) => {
    expect(maskText(text)).not.toContain('hunter2');
    expect(maskText(text)).toContain(M);
  });

  it('leaves ordinary text alone', () => {
    const text = 'docker-entrypoint.sh node dist/index.js --port 8787 http://host:80/a@b';
    expect(maskText(text)).toBe(text);
  });
});

describe('redactSecrets on Dockhand responses', () => {
  it('masks commands, including a value passed as the next argument', () => {
    const inspect = { Args: ['--token', 'hunter2', '--password=hunter2'], Config: { Cmd: ['run', '-v'] } };
    expect(redactSecrets(inspect)).toEqual({
      Args: ['--token', M, `--password=${M}`],
      Config: { Cmd: ['run', '-v'] }
    });
  });

  it('masks secret-looking labels and fields but not flags or IDs', () => {
    const data = {
      Labels: { 'homepage.widget.key': 'abc', 'homepage.name': 'App', 'traefik.http.middlewares.a.basicauth.users': 'u:h' },
      webhookSecret: 'abc',
      credentialId: 1,
      hasTlsKey: false,
      secretProvider: { type: 'vault', name: 'main' }
    };
    expect(redactSecrets(data)).toEqual({
      Labels: { 'homepage.widget.key': M, 'homepage.name': 'App', 'traefik.http.middlewares.a.basicauth.users': M },
      webhookSecret: M,
      credentialId: 1,
      hasTlsKey: false,
      secretProvider: { type: 'vault', name: 'main' }
    });
  });

  it('masks stack variables by their name, keeping the *** placeholder', () => {
    const data = {
      variables: [
        { key: 'DB_PASSWORD', value: 'hunter2', isSecret: false },
        { key: 'API_KEY', value: '***', isSecret: true },
        { key: 'TZ', value: 'UTC', isSecret: false }
      ]
    };
    expect((redactSecrets(data) as typeof data).variables.map((v) => v.value)).toEqual([M, '***', 'UTC']);
  });

  it('masks file contents', () => {
    expect(redactSecrets({ content: 'DB_PASSWORD=hunter2\n' })).toEqual({ content: `DB_PASSWORD=${M}\n` });
  });
});

describe('restoreFile', () => {
  const current = 'A=1\nDB_PASSWORD=hunter2\nKEY_SECRET="x\ny"\n# DB_PASSWORD=older\n';

  it('puts the real values back behind unchanged placeholders', () => {
    const edited = maskFile(current).replace('A=1', 'A=2');
    expect(restoreFile(edited, current)).toBe(current.replace('A=1', 'A=2'));
  });

  it('accepts a new value in place of a placeholder', () => {
    expect(restoreFile('DB_PASSWORD=new\n', current)).toBe('DB_PASSWORD=new\n');
  });

  it('refuses a placeholder it cannot match, rather than writing it', () => {
    expect(() => restoreFile(`NEW_TOKEN=${M}\n`, current)).toThrow('NEW_TOKEN');
  });
});

describe('maskText on large output', () => {
  it.each(['x', '-', 'a.', 'http://', '--a ', 'a=', '-----BEGIN ', 'authorization '])(
    'stays fast on a long run of %j',
    (unit) => {
      const started = Date.now();
      maskText(unit.repeat(200_000 / unit.length));
      expect(Date.now() - started).toBeLessThan(1_000);
    }
  );
});

describe('short password flags of known tools', () => {
  it.each([
    'redis-cli -a hunter2pw ping',
    'valkey-cli -h cache --pass hunter2pw ping',
    'mysqladmin ping -uroot -phunter2pw',
    'sshpass -p hunter2pw ssh host',
    'mongosh -u admin -p hunter2pw'
  ])('masks %s', (command) => {
    expect(maskText(command)).not.toContain('hunter2pw');
    expect(maskText(command)).toContain(M);
  });

  it('masks them in an argument list', () => {
    const test = ['CMD', 'redis-cli', '-a', 'hunter2pw', 'ping'];
    expect(redactSecrets({ Test: test })).toEqual({ Test: ['CMD', 'redis-cli', '-a', M, 'ping'] });
  });

  it.each(['psql -p 5432', 'docker run -p 80:80 nginx', 'ls -a /data', 'mysql -P 3306'])('leaves %s alone', (command) => {
    expect(maskText(command)).toBe(command);
  });
});

describe('copies of a known secret', () => {
  it('masks a value wherever else it appears in the same response', () => {
    const result = redactSecrets({
      Healthcheck: { Test: ['CMD', 'check', 'hunter2pw'] },
      Args: ['--requirepass', 'hunter2pw'],
      Log: 'auth as hunter2pw ok'
    });
    expect(JSON.stringify(result)).not.toContain('hunter2pw');
  });

  it('learns secrets from env entries with secret names, but not ordinary ones', () => {
    const result = redactSecrets({
      Env: ['DB_PASSWORD=hunter2pw', 'TZ=Australia/Sydney'],
      Cmd: ['connect', 'hunter2pw', 'Australia/Sydney']
    });
    expect(result).toMatchObject({ Cmd: ['connect', M, 'Australia/Sydney'] });
  });

  it('does not blank out short values everywhere', () => {
    expect(redactSecrets({ password: 'db', image: 'db:latest' })).toEqual({ password: M, image: 'db:latest' });
  });

  it('leaves a network sandbox path alone', () => {
    const data = { SandboxKey: '/var/run/docker/netns/abc' };
    expect(redactSecrets(data)).toEqual(data);
  });
});

describe('tool flag patterns on large output', () => {
  it.each(['redis-cli ', 'mysql x ', 'sshpass -x '])('stays fast on a long run of %j', (unit) => {
    const started = Date.now();
    maskText(unit.repeat(200_000 / unit.length));
    expect(Date.now() - started).toBeLessThan(2_000);
  });
});

describe('inline lists in compose files', () => {
  const line = '      test: ["CMD", "redis-cli", "-a", "hunter2pw", "ping"]';

  it('masks a password inside one', () => {
    expect(maskFile(line)).toBe(`      test: ["CMD", "redis-cli", "-a", "${M}", "ping"]`);
  });

  it('restores it on write', () => {
    expect(restoreFile(maskFile(line), line)).toBe(line);
  });

  it('leaves a list without secrets exactly as written', () => {
    const plain = '    test: [ "CMD",  "true" ]';
    expect(maskFile(plain)).toBe(plain);
  });
});
