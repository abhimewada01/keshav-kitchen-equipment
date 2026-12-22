import { pbkdf2Sync, randomBytes } from 'node:crypto';

const iterations = 600_000;
const salt = randomBytes(16);
const input = process.stdin;
const output = process.stdout;
const password = [];

if (!input.isTTY || !output.isTTY) {
  throw new Error('Run this command in an interactive terminal so the password is not echoed.');
}

output.write('Admin password (hidden): ');
input.setRawMode(true);
input.resume();
input.on('data', chunk => {
  for (const byte of chunk) {
    if (byte === 3) {
      output.write('\nCancelled.\n');
      process.exit(1);
    }
    if (byte === 13 || byte === 10) {
      input.setRawMode(false);
      input.pause();
      const text = Buffer.from(password).toString('utf8');
      if (text.length < 14 || text.length > 1024) {
        throw new Error('Use an admin password between 14 and 1024 characters.');
      }
      const hash = pbkdf2Sync(text, salt, iterations, 32, 'sha256');
      output.write('\nSet these Cloudflare Worker secrets; the password itself is never printed:\n');
      output.write(`ADMIN_PASSWORD_SALT=${salt.toString('hex')}\n`);
      output.write(`ADMIN_PASSWORD_HASH=${hash.toString('hex')}\n`);
      process.exit(0);
    }
    if (byte === 8 || byte === 127) password.pop();
    else password.push(byte);
  }
});
