// E2E-тест SSE-моста: поднимает server.js, открывает HEALME в Chromium,
// подключается к MCP по SSE как обычный AI-клиент и проходит сценарий записи
// (открыть форму → заполнить → ошибка валидации → подтвердить → список записей).
// Требуется запущенный сайт: python server.py в корне проекта (или HEALME_URL).
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { SSEClientTransport } from '@modelcontextprotocol/sdk/client/sse.js';

const SITE = process.env.HEALME_URL || 'http://127.0.0.1:5500/';
const PORT = Number(process.env.MCP_TEST_PORT || 7799);
const TOKEN = 'bridge-test-token';
const serverPath = fileURLToPath(new URL('../server.js', import.meta.url));

let fails = 0;
const check = (cond, name) => { console.log((cond ? 'PASS' : 'FAIL') + ' ' + name); if (!cond) fails++; };
const sleep = ms => new Promise(r => setTimeout(r, ms));

async function getJson(path) {
  const res = await fetch('http://127.0.0.1:' + PORT + path);
  if (!res.ok) throw new Error('HTTP ' + res.status + ' ' + path);
  return res.json();
}

async function waitFor(fn, timeout, label) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeout) {
    try { if (await fn()) return true; } catch (e) { /* ещё не готово */ }
    await sleep(200);
  }
  throw new Error('Таймаут ожидания: ' + label);
}

const child = spawn(process.execPath, [serverPath], {
  env: { ...process.env, MCP_PORT: String(PORT), MCP_TOKEN: TOKEN, HEALME_URL: SITE },
  stdio: ['ignore', 'pipe', 'pipe']
});
child.stdout.on('data', d => process.stdout.write('[server] ' + d));
child.stderr.on('data', d => process.stdout.write('[server] ' + d));

let browser = null;
let client = null;

try {
  await waitFor(async () => (await fetch('http://127.0.0.1:' + PORT + '/health')).ok, 15000, 'запуск MCP-сервера');
  check(true, 'server.js поднял HTTP/SSE-мост на порту ' + PORT);

  browser = await chromium.launch({ headless: true });
  const page = await browser.newPage();
  const url = SITE + (SITE.includes('?') ? '&' : '?')
    + 'mcp=' + encodeURIComponent('http://127.0.0.1:' + PORT + '/events')
    + '&mcpToken=' + TOKEN;
  await page.goto(url, { waitUntil: 'load', timeout: 30000 });

  await waitFor(async () => (await getJson('/status')).pages.length > 0, 20000, 'подключение вкладки к мосту');
  const status = await getJson('/status');
  check(status.pages.length === 1, 'вкладка подключилась к мосту: ' + status.pages[0].url);

  client = new Client({ name: 'healme-bridge-test', version: '1.0.0' });
  await client.connect(new SSEClientTransport(new URL('http://127.0.0.1:' + PORT + '/mcp/sse')));
  check(true, 'MCP-клиент подключился по SSE (/mcp/sse)');

  const call = async (name, args = {}) => {
    const res = await client.callTool({ name, arguments: args });
    const text = (res.content || []).filter(c => c.type === 'text').map(c => c.text).join('\n');
    try { return JSON.parse(text); } catch (e) { return { ok: false, error: 'не JSON: ' + text }; }
  };

  const { tools } = await client.listTools();
  const names = tools.map(t => t.name);
  const expected = ['page_status', 'list_psychologists', 'get_free_slots', 'open_form', 'select_day',
    'select_time', 'click_next', 'fill_form', 'set_field', 'read_form', 'click_submit', 'book_slot', 'list_bookings'];
  check(expected.every(n => names.includes(n)), 'tools/list содержит все инструменты: ' + names.join(', '));

  const ps = await call('page_status');
  check(ps.pages.length === 1 && ps.page && ps.page.ok, 'page_status видит вкладку и состояние страницы');
  check(Array.isArray(ps.page.actions) && ps.page.actions.includes('fill_form'), 'страница сообщила свои действия: ' + (ps.page.actions || []).join(', '));

  const psy = await call('list_psychologists');
  check(psy.ok && psy.count === 4, 'list_psychologists: найдено ' + psy.count + ' психологов');

  const slots = await call('get_free_slots', { psychologist: 'maria' });
  check(slots.ok && slots.days.length > 0, 'get_free_slots: свободные дни — ' + (slots.days || []).map(d => d.day).join(', '));
  const d0 = slots.days[0];

  const opened = await call('open_form', { psychologist: 'maria', day: d0.day, time: d0.freeSlots[0] });
  check(opened.ok && opened.day === d0.day && opened.time === d0.freeSlots[0],
    'open_form: открыта форма на ' + opened.day + ' ' + opened.time);
  check(opened.form && opened.form.open === true, 'форма действительно отрисована на странице');

  const filled = await call('fill_form', { name: 'Мост Тестов', email: 'bridge@example.com', comment: 'Заполнено MCP через SSE' });
  check(filled.ok && filled.form.name === 'Мост Тестов' && filled.form.email === 'bridge@example.com',
    'fill_form: имя и email в полях формы');
  check(filled.form.consent === true, 'fill_form: согласие на обработку данных отмечено');
  check(filled.form.comment === 'Заполнено MCP через SSE', 'fill_form: комментарий записан');

  const one = await call('set_field', { field: 'name', value: 'А' });
  check(one.ok && one.form.name === 'А', 'set_field: изменено только имя');
  const bad = await call('click_submit');
  check(bad.ok === false && /имя/i.test(bad.error || ''), 'click_submit: валидация формы не пропустила короткое имя — ' + bad.error);

  const again = await call('fill_form', { name: 'Мост Тестов', email: 'bridge@example.com' });
  check(again.form.errors.name === '', 'fill_form: подсветка ошибки сброшена после исправления');
  const submitted = await call('click_submit');
  check(submitted.ok === true && !!submitted.bookingId, 'click_submit: запись создана — ' + submitted.bookingId);
  check(submitted.booking && submitted.booking.psychologist === 'Мария Лебедева'
    && submitted.booking.day === d0.day && submitted.booking.time === d0.freeSlots[0],
    'click_submit вернул запись из IndexedDB: ' + JSON.stringify(submitted.booking));

  const auto = await call('book_slot', { psychologist: 'igor', name: 'Второй Клиент', email: 'second@example.com' });
  check(auto.ok === true && !!auto.bookingId, 'book_slot (полный сценарий, автоподбор): ' + (auto.message || auto.error));

  const list = await call('list_bookings');
  const ids = (list.bookings || []).map(b => b.id);
  check(ids.includes(submitted.bookingId) && ids.includes(auto.bookingId),
    'list_bookings: обе записи на месте (' + ids.length + ' всего)');
} catch (e) {
  check(false, 'исключение: ' + ((e && e.stack) || e));
} finally {
  if (client) await client.close().catch(() => {});
  if (browser) await browser.close().catch(() => {});
  child.kill();
  await sleep(300);
}

console.log(fails ? 'ПРОВАЛЕНО проверок: ' + fails : 'SSE-мост: все проверки пройдены');
process.exit(fails ? 1 : 0);
