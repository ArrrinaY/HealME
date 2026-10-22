/* HEALME MCP server (SSE + мост в браузер)
 *
 * MCP-инструменты не запускают свой браузер: сервер поднимает HTTP/SSE-мост,
 * к которому подключается открытая вкладка HEALME (js/mcp-bridge.js).
 * Инструмент отправляет вкладке имя действия (open_form, fill_form, click_submit…),
 * вкладка выполняет функцию из js/mcp-actions.js над настоящей формой и
 * возвращает результат. Записи остаются в IndexedDB браузера пользователя.
 *
 * Запуск:
 *   node server.js            # MCP по SSE: http://127.0.0.1:7788/mcp/sse
 *   node server.js --stdio    # то же, но MCP-транспорт stdio (для клиентов без SSE)
 *
 * Переменные окружения: MCP_HOST, MCP_PORT, MCP_TOKEN, HEALME_URL.
 */
import http from 'node:http';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { SSEServerTransport } from '@modelcontextprotocol/sdk/server/sse.js';
import { z } from 'zod';
import { createBridge } from './bridge.js';

const HOST = process.env.MCP_HOST || '127.0.0.1';
const PORT = Number(process.env.MCP_PORT || 7788);
const TOKEN = process.env.MCP_TOKEN || 'healme-local';
const SITE = process.env.HEALME_URL || 'http://127.0.0.1:5500/';
const STDIO = process.argv.includes('--stdio');

const log = (...args) => console.error('[healme-mcp]', ...args);
const bridge = createBridge({ token: TOKEN, log });
const json = value => ({ content: [{ type: 'text', text: JSON.stringify(value, null, 2) }] });

async function run(action, args = {}, timeout = 15000) {
  try {
    const result = await bridge.callPage(action, args, { timeout });
    return (result && typeof result === 'object') ? result : { ok: true, result };
  } catch (e) {
    return { ok: false, error: String((e && e.message) || e) };
  }
}

/* ---------- MCP-инструменты ---------- */

function createMcpServer() {
  const mcp = new McpServer({ name: 'healme-mcp', version: '3.0.0' });

  mcp.tool(
    'page_status',
    'Показывает, какая вкладка HEALME подключена к мосту, какие действия ей доступны и что сейчас на экране. Начните с этого инструмента, если непонятно, открыт ли сайт.',
    {},
    async () => {
      const current = bridge.status();
      const live = current.pages.length ? await run('status', {}, 5000) : null;
      return json({ ...current, site: SITE, page: live });
    }
  );

  mcp.tool(
    'list_psychologists',
    'Возвращает список психологов HEALME: id, имя, специализация, цена, формат, рейтинг.',
    {},
    async () => json(await run('list_psychologists'))
  );

  mcp.tool(
    'get_free_slots',
    'Свободные слоты психолога на ближайшие 14 дней — читаются с настоящего экрана выбора времени (клики по дням).',
    { psychologist: z.string().describe('id или имя психолога, например maria или «Мария Лебедева»') },
    async ({ psychologist }) => json(await run('get_free_slots', { psychologist }))
  );

  mcp.tool(
    'open_form',
    'Открывает экран записи: переходит на выбор времени, выбирает день и слот, нажимает «Продолжить запись». После этого можно заполнять форму.',
    {
      psychologist: z.string().describe('id или имя психолога, например maria'),
      day: z.string().optional().describe('Дата YYYY-MM-DD; по умолчанию ближайший день'),
      time: z.string().optional().describe('Время ЧЧ:ММ; по умолчанию первый свободный слот')
    },
    async ({ psychologist, day, time }) => json(await run('open_form', { psychologist, day, time }))
  );

  mcp.tool(
    'select_day',
    'Нажимает кнопку дня на экране выбора времени и возвращает свободные слоты этого дня.',
    { day: z.string().optional().describe('Дата YYYY-MM-DD; по умолчанию первый день') },
    async ({ day }) => json(await run('select_day', { day }))
  );

  mcp.tool(
    'select_time',
    'Нажимает кнопку времени на экране выбора времени.',
    { time: z.string().optional().describe('Время ЧЧ:ММ; по умолчанию первый свободный слот') },
    async ({ time }) => json(await run('select_time', { time }))
  );

  mcp.tool(
    'click_next',
    'Нажимает кнопку «Продолжить запись» и ждёт появления формы.',
    {},
    async () => json(await run('click_next'))
  );

  mcp.tool(
    'fill_form',
    'Заполняет поля формы записи: имя, email, комментарий и/или согласие на обработку данных. Если передан psychologist — сначала откроет форму. Кнопку не нажимает.',
    {
      psychologist: z.string().optional().describe('Психолог: если указан, форма будет открыта автоматически'),
      day: z.string().optional().describe('Дата YYYY-MM-DD (вместе с psychologist)'),
      time: z.string().optional().describe('Время ЧЧ:ММ (вместе с psychologist)'),
      name: z.string().optional().describe('Имя клиента (в форме нужно минимум 2 символа)'),
      email: z.string().optional().describe('Email в формате name@mail.ru'),
      comment: z.string().optional().describe('Комментарий, до 300 символов'),
      consent: z.boolean().optional().describe('Согласие на обработку персональных данных')
    },
    async ({ psychologist, day, time, ...fields }) => {
      if (psychologist) {
        const opened = await run('open_form', { psychologist, day, time });
        if (opened.ok === false) return json(opened);
      }
      return json(await run('fill_form', fields));
    }
  );

  mcp.tool(
    'set_field',
    'Меняет одно поле формы — удобно, когда нужно поправить только имя или email.',
    {
      field: z.enum(['name', 'email', 'comment', 'consent']).describe('Какое поле менять'),
      value: z.string().describe('Новое значение; для consent — true/false')
    },
    async ({ field, value }) => json(await run('set_field', { field, value }))
  );

  mcp.tool(
    'read_form',
    'Возвращает текущие значения формы и тексты ошибок валидации.',
    {},
    async () => json(await run('read_form'))
  );

  mcp.tool(
    'click_submit',
    'Нажимает «Продолжить запись», ждёт результат и возвращает id созданной записи или текст ошибки.',
    {},
    async () => json(await run('click_submit'))
  );

  mcp.tool(
    'book_slot',
    'Полный сценарий записи: открыть форму, заполнить имя и email, поставить согласие, подтвердить. Данные сохраняются в IndexedDB браузера.',
    {
      psychologist: z.string().describe('id или имя психолога, например maria'),
      name: z.string().describe('Имя клиента'),
      email: z.string().describe('Email клиента'),
      day: z.string().optional().describe('Дата YYYY-MM-DD; по умолчанию ближайший свободный день'),
      time: z.string().optional().describe('Время ЧЧ:ММ; по умолчанию первый свободный слот'),
      comment: z.string().optional().describe('Необязательный комментарий')
    },
    async ({ psychologist, name, email, day, time, comment }) => {
      const opened = await run('open_form', { psychologist, day, time });
      if (opened.ok === false) return json({ ok: false, stage: 'open_form', error: opened.error, details: opened });

      const filled = await run('fill_form', { name, email, comment, consent: true });
      if (filled.ok === false) return json({ ok: false, stage: 'fill_form', error: filled.error, details: filled });

      const submitted = await run('click_submit', {}, 20000);
      return json({
        ok: submitted.ok === true,
        stage: submitted.ok === true ? 'done' : 'click_submit',
        psychologist: opened.psychologist,
        day: opened.day,
        time: opened.time,
        bookingId: submitted.bookingId || null,
        booking: submitted.booking || null,
        error: submitted.error || null,
        message: submitted.ok === true
          ? 'Бронь оформлена: ' + ((opened.psychologist && opened.psychologist.name) || psychologist) + ', ' + opened.day + ' ' + opened.time + '.'
          : undefined,
        storage: 'IndexedDB браузера (healme/kv)'
      });
    }
  );

  mcp.tool(
    'list_bookings',
    'Возвращает записи из IndexedDB браузера: психолог, дата, время, статус, отзыв.',
    {},
    async () => json(await run('list_bookings'))
  );

  return mcp;
}

/* ---------- MCP поверх SSE ---------- */

const sessions = new Map();

async function openSse(req, res) {
  const transport = new SSEServerTransport('/mcp/messages', res);
  const mcp = createMcpServer();
  sessions.set(transport.sessionId, { transport, mcp });
  transport.onclose = () => {
    sessions.delete(transport.sessionId);
    log('MCP-клиент отключён: ' + transport.sessionId);
  };
  log('MCP-клиент подключён: ' + transport.sessionId);
  await mcp.connect(transport);
}

async function postMcpMessage(req, res, url) {
  const sessionId = url.searchParams.get('sessionId') || '';
  const session = sessions.get(sessionId);
  if (!session) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('MCP-сессия не найдена: ' + sessionId);
    return;
  }
  await session.transport.handlePostMessage(req, res);
}

/* ---------- HTTP: мост + MCP ---------- */

const httpServer = http.createServer(async (req, res) => {
  try {
    if (bridge.handle(req, res)) return;

    const url = new URL(req.url, 'http://' + (req.headers.host || HOST));
    if (url.pathname === '/mcp/sse' && req.method === 'GET') return void await openSse(req, res);
    if (url.pathname === '/mcp/messages' && req.method === 'POST') return void await postMcpMessage(req, res, url);

    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Не найдено: ' + url.pathname);
  } catch (e) {
    log('ошибка запроса:', e);
    if (!res.headersSent) res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' });
    if (!res.writableEnded) res.end(JSON.stringify({ ok: false, error: String((e && e.message) || e) }));
  }
});

httpServer.listen(PORT, HOST, () => {
  log('мост для вкладки:  http://' + HOST + ':' + PORT + '/events');
  log('MCP по SSE:        http://' + HOST + ':' + PORT + '/mcp/sse');
  log('статус:            http://' + HOST + ':' + PORT + '/status');
  log('сайт:              ' + SITE + '  (python server.py)');
});

httpServer.on('error', err => {
  if (err && err.code === 'EADDRINUSE') {
    log('порт ' + PORT + ' уже занят: скорее всего, запущен ещё один сервер (npm run bridge).');
    log('Остановите его — OpenCode запускает MCP сам. Либо задайте другой MCP_PORT и откройте сайт с ?mcp=http://127.0.0.1:ПОРТ/events');
  } else {
    log('HTTP-сервер не запустился: ' + ((err && err.message) || err));
  }
  process.exit(1);
});

if (STDIO) {
  const mcp = createMcpServer();
  await mcp.connect(new StdioServerTransport());
  log('MCP-транспорт: stdio');
}

function shutdown() {
  bridge.close();
  for (const s of sessions.values()) {
    Promise.resolve(s.transport.close()).catch(() => {});
  }
  sessions.clear();
  httpServer.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 500).unref();
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
