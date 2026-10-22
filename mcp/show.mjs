/* Открывает HEALME в обычном браузере по умолчанию — в вашей вкладке,
 * с вашим профилем и вашей IndexedDB. Страница сама подключится к MCP-мосту
 * (js/mcp-bridge.js), если запущен `npm run bridge`.
 *
 *   npm run site
 */
import { spawn } from 'node:child_process';

const url = process.env.HEALME_URL || 'http://127.0.0.1:5500/';

const command = process.platform === 'win32'
  ? ['cmd', ['/c', 'start', '', url]]
  : process.platform === 'darwin'
    ? ['open', [url]]
    : ['xdg-open', [url]];

const child = spawn(command[0], command[1], { detached: true, stdio: 'ignore' });
child.on('error', err => {
  console.error('Не удалось открыть браузер:', err.message);
  console.error('Откройте вручную:', url);
});
child.unref();

console.log('Открываю ' + url);
console.log('Если запущен `npm run bridge`, в левом нижнем углу появится «MCP подключён».');
