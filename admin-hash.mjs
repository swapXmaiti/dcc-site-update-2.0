import { createInterface } from 'node:readline';
import { Writable } from 'node:stream';
import { hashPassword } from '../netlify/lib/auth.mjs';

const terminal = process.stdin.isTTY;
let password;
if (terminal) {
  const hidden = new Writable({ write(_text, _encoding, callback) { callback(); } });
  const prompt = createInterface({ input: process.stdin, output: hidden, terminal: true, historySize: 0 });
  process.stderr.write('Initial administrator password (input hidden) ');
  password = await new Promise(resolve => prompt.question('', resolve));
  prompt.close();
  process.stderr.write('\n');
} else {
  let received = '';
  for await (const chunk of process.stdin) received += chunk.toString();
  password = received.replace(/\r?\n$/, '');
}
if (!password || password.length > 240 || /[\r\n]/.test(password)) throw new Error('Enter a single password of 1 to 240 characters.');
process.stdout.write(await hashPassword(password) + '\n');
