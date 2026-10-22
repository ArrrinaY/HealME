/* HEALME MCP bridge (сервер)
 * SSE-мост между MCP-сервером и открытой вкладкой HEALME.
 *
 *   вкладка  --GET /events-->  сервер   (команды приходят событиями SSE)
 *   вкладка  --POST /result->  сервер   (ответ на команду, SSE односторонний)
 *   CLI/тест --POST /command-> сервер   (прямой вызов действия без MCP-клиента)
 *
 * Мост не знает, что именно делает страница: он передаёт имя действия
 * (open_form, fill_form, click_submit, ...) и аргументы, а вкладка сама
 * выполняет функцию из js/mcp-actions.js и возвращает JSON.
 */
import crypto from 'node:crypto';

const MAX_BODY = 256 * 1024;

function corsHeaders() {
  return {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'content-type, x-mcp-token',
    'Access-Control-Max-Age': '600'
  };
}

function readBody(req, limit = MAX_BODY) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', chunk => {
      size += chunk.length;
      if (size > limit) {
        reject(new Error('Тело запроса больше ' + limit + ' байт'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

function sendJson(res, code, value) {
  if (res.writableEnded) return;
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', ...corsHeaders() });
  res.end(JSON.stringify(value));
}

/* ---------- мост ---------- */

export function createBridge({ token = 'healme-local', log = () => {} } = {}) {
  const pages = new Map();     // id -> { id, res, url, title, actions, connectedAt }
  const pending = new Map();   // id команды -> { resolve, reject, timer, pageId }
  let counter = 0;

  const sameToken = value => {
    const a = Buffer.from(String(value || ''));
    const b = Buffer.from(String(token));
    return a.length === b.length && crypto.timingSafeEqual(a, b);
  };

  // SSE-событие. Возвращает false, если соединение уже закрыто.
  function writeEvent(res, event, data) {
    try {
      res.write('event: ' + event + '\ndata: ' + JSON.stringify(data) + '\n\n');
      return true;
    } catch (e) {
      return false;
    }
  }

  function openEvents(req, res, url) {
    if (!sameToken(url.searchParams.get('token'))) return sendJson(res, 401, { ok: false, error: 'Неверный токен моста' });

    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
      ...corsHeaders()
    });
    res.flushHeaders?.();
    if (res.socket) res.socket.setNoDelay(true);

    const page = {
      id: crypto.randomUUID(),
      res,
      url: String(url.searchParams.get('url') || ''),
      title: String(url.searchParams.get('title') || ''),
      actions: String(url.searchParams.get('actions') || '').split(',').filter(Boolean),
      connectedAt: Date.now()
    };
    pages.set(page.id, page);
    log('вкладка подключена: ' + (page.url || '(адрес не передан)'));

    writeEvent(res, 'hello', { clientId: page.id, actions: page.actions, ping: 15000 });

    const cleanup = () => {
      if (!pages.has(page.id)) return;
      pages.delete(page.id);
      log('вкладка отключена: ' + (page.url || page.id));
    };
    req.on('close', cleanup);
    req.on('error', cleanup);
  }

  async function receiveResult(req, res, url) {
    if (!sameToken(req.headers['x-mcp-token'] || url.searchParams.get('token'))) {
      return sendJson(res, 401, { ok: false, error: 'Неверный токен моста' });
    }
    let body;
    try {
      body = JSON.parse(await readBody(req));
    } catch (e) {
      return sendJson(res, 400, { ok: false, error: String(e.message || e) });
    }

    const item = pending.get(body?.id);
    if (!item) return sendJson(res, 404, { ok: false, error: 'Неизвестная или устаревшая команда' });

    pending.delete(item.id);
    clearTimeout(item.timer);
    if (body.page && item.pageId && body.page !== item.pageId) {
      const err = new Error('Ответ пришёл от другой вкладки');
      item.reject(err);
      return sendJson(res, 409, { ok: false, error: err.message });
    }
    item.resolve(body.result);
    sendJson(res, 200, { ok: true });
  }

  async function command(req, res) {
    if (!sameToken(req.headers['x-mcp-token'] || '')) {
      return sendJson(res, 401, { ok: false, error: 'Неверный токен моста (заголовок x-mcp-token)' });
    }
    let body;
    try {
      body = JSON.parse(await readBody(req));
    } catch (e) {
      return sendJson(res, 400, { ok: false, error: String(e.message || e) });
    }
    if (!body || !body.action) return sendJson(res, 400, { ok: false, error: 'Нужно поле action' });
    try {
      sendJson(res, 200, await callPage(body.action, body.args || {}, { timeout: body.timeout }));
    } catch (e) {
      sendJson(res, 200, { ok: false, error: String((e && e.message) || e) });
    }
  }

  function status() {
    return {
      ok: true,
      pages: Array.from(pages.values()).map(p => ({
        id: p.id, url: p.url, title: p.title, actions: p.actions, connectedAt: p.connectedAt
      })),
      pending: pending.size
    };
  }

  // Вызов действия на странице. Если вкладок несколько — берём последнюю.
  function callPage(action, args = {}, { timeout = 15000, pageId } = {}) {
    const page = pageId ? pages.get(pageId) : Array.from(pages.values()).pop();
    if (!page) {
      return Promise.reject(new Error(
        'Вкладка HEALME не подключена к MCP-мосту. Откройте http://127.0.0.1:5500/ в браузере — ' +
        'страница подключится сама.'
      ));
    }

    const id = 'c' + Date.now().toString(36) + (++counter).toString(36);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error('Действие «' + action + '» не ответило за ' + timeout + ' мс'));
      }, Math.max(1000, Number(timeout) || 15000));

      pending.set(id, { id, resolve, reject, timer, pageId: page.id });
      if (!writeEvent(page.res, 'command', { id, page: page.id, action, args })) {
        pending.delete(id);
        clearTimeout(timer);
        pages.delete(page.id);
        reject(new Error('Соединение с вкладкой потеряно — обновите страницу HEALME.'));
      }
    });
  }

  // Роутер моста: true — запрос обработан здесь.
  function handle(req, res) {
    let url;
    try {
      url = new URL(req.url, 'http://' + (req.headers.host || '127.0.0.1'));
    } catch (e) {
      sendJson(res, 400, { ok: false, error: 'Некорректный адрес' });
      return true;
    }

    if (req.method === 'OPTIONS') {
      res.writeHead(204, corsHeaders());
      res.end();
      return true;
    }

    switch (url.pathname) {
      case '/events':
        if (req.method === 'GET') { openEvents(req, res, url); return true; }
        break;
      case '/result':
        if (req.method === 'POST') { receiveResult(req, res, url); return true; }
        break;
      case '/command':
        if (req.method === 'POST') { command(req, res); return true; }
        break;
      case '/status':
        if (req.method === 'GET') { sendJson(res, 200, status()); return true; }
        break;
      case '/health':
        if (req.method === 'GET') { sendJson(res, 200, { ok: true, uptime: process.uptime() }); return true; }
        break;
      case '/':
        if (req.method === 'GET') {
          res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8', ...corsHeaders() });
          res.end('HEALME MCP bridge\nВкладок подключено: ' + pages.size + '\nMCP (SSE): /mcp/sse\nСтатус: /status\n');
          return true;
        }
        break;
    }
    return false;
  }

  const heartbeat = setInterval(() => {
    for (const page of pages.values()) {
      try { page.res.write(': ping\n\n'); } catch (e) { pages.delete(page.id); }
    }
  }, 15000);
  heartbeat.unref?.();

  function close() {
    clearInterval(heartbeat);
    for (const page of pages.values()) {
      try { page.res.end(); } catch (e) {}
    }
    pages.clear();
    for (const item of pending.values()) {
      clearTimeout(item.timer);
      item.reject(new Error('Сервер MCP остановлен'));
    }
    pending.clear();
  }

  return { handle, callPage, status, close, token };
}
