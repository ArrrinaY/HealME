/* Быстрая бронь через SSE-мост — без MCP-клиента и без Playwright.
 * Нужны: запущенный MCP-сервер (npm run bridge) и открытая вкладка HEALME.
 * Скрипт отправляет на мост те же команды, что и AI: open_form → fill_form → click_submit.
 *
 * Примеры:
 *   npm run book -- --psy maria --name "Анна Смирнова" --email anna@mail.ru
 *   npm run book -- --psy "Игорь Соколов" --name Анна --email a@ya.ru --day 2026-10-20 --time 15:30
 */
const argv = process.argv.slice(2);
const arg = name => {
  const i = argv.indexOf('--' + name);
  if (i < 0) return undefined;
  const v = argv[i + 1];
  if (v === undefined || v.startsWith('--')) { console.error('Не указано значение --' + name); process.exit(2); }
  return v;
};

const psychologist = arg('psy') || 'maria';
const name = arg('name');
const email = arg('email');
const day = arg('day');
const time = arg('time');
const comment = arg('comment');

if (!name || !email) {
  console.error('Нужно указать --name и --email. Например:\n' +
    '  npm run book -- --psy maria --name "Анна Смирнова" --email anna@mail.ru');
  process.exit(2);
}

const base = process.env.MCP_BRIDGE || 'http://127.0.0.1:7788';
const token = process.env.MCP_TOKEN || 'healme-local';

async function call(action, args = {}) {
  const res = await fetch(base + '/command', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-mcp-token': token },
    body: JSON.stringify({ action, args })
  });
  if (!res.ok) throw new Error('Мост ответил HTTP ' + res.status + ' — проверьте MCP_TOKEN');
  return res.json();
}

try {
  const opened = await call('open_form', { psychologist, day, time });
  if (!opened.ok) {
    console.error('Не удалось открыть форму:', opened.error);
    process.exit(1);
  }
  console.log(`Форма открыта: ${opened.psychologist.name}, ${opened.day} ${opened.time}`);

  const filled = await call('fill_form', { name, email, comment, consent: true });
  if (!filled.ok) {
    console.error('Не удалось заполнить форму:', filled.error);
    process.exit(1);
  }

  const result = await call('click_submit');
  if (!result.ok) {
    console.error('Бронь не удалась:', result.error);
    process.exit(1);
  }
  console.log('Запись создана:', JSON.stringify(result.booking));
  console.log('Хранилище: IndexedDB браузера (healme/kv), запись видна в «Моих записях».');
} catch (e) {
  console.error(String((e && e.message) || e));
  console.error('Проверьте, что запущены `npm run bridge` и сайт (python server.py), а вкладка HEALME открыта.');
  process.exit(1);
}
