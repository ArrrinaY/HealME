/* HEALME MCP bridge (страница)
 * Подключается к локальному MCP-серверу по Server-Sent Events и выполняет
 * команды над интерфейсом: каждая команда — отдельная функция из
 * js/mcp-actions.js. Ответ возвращается POST-запросом (SSE — односторонний канал).
 *
 * Адрес моста берётся из <meta name="healme-mcp" content="http://127.0.0.1:7788/events">
 * (можно переопределить в адресе страницы: ?mcp=http://127.0.0.1:7788/events),
 * токен — из <meta name="healme-mcp-token"> или ?mcpToken=...
 * Если сервер не запущен, страница работает как обычно: мост молча переподключается.
 */
(function () {
'use strict';

if (window.__HEALME_MCP_BRIDGE__) return;
window.__HEALME_MCP_BRIDGE__ = true;

const meta = name => {
  const el = document.querySelector('meta[name="' + name + '"]');
  return (el && el.getAttribute('content')) || '';
};
const qs = new URLSearchParams(location.search);
const rawUrl = qs.get('mcp') || meta('healme-mcp') || 'http://127.0.0.1:7788/events';
const token = qs.get('mcpToken') || meta('healme-mcp-token') || 'healme-local';
if (rawUrl === 'off' || !('EventSource' in window)) return;

const base = new URL(rawUrl, location.href).toString();
const resultUrl = new URL('/result', base).toString();

let source = null;
let retryTimer = null;
let backoff = 1000;
let badge = null;

const actions = () => window.HEALME_MCP_ACTIONS || {};

/* ---------- индикатор в углу страницы ---------- */

function badgeEl() {
  if (badge) return badge;
  badge = document.createElement('div');
  badge.id = 'mcp-badge';
  badge.style.cssText = [
    'position:fixed', 'left:14px', 'bottom:14px', 'z-index:2147483000',
    'display:flex', 'align-items:center', 'gap:7px',
    'padding:7px 11px', 'border-radius:999px',
    'background:rgba(29,40,64,.88)', 'color:#fff',
    'font:500 12px/1 Inter,system-ui,-apple-system,sans-serif',
    'box-shadow:0 6px 18px rgba(29,40,64,.22)',
    'pointer-events:none', 'opacity:0', 'transition:opacity .2s ease'
  ].join(';');
  badge.innerHTML = '<i style="width:7px;height:7px;border-radius:50%;background:#C2F439;display:block"></i><span>MCP подключён</span>';
  badge.title = 'AI-клиент может заполнять форму на этой странице';
  document.body.appendChild(badge);
  return badge;
}

function showBadge(on) {
  const el = badgeEl();
  el.style.opacity = on ? '1' : '0';
}

/* ---------- соединение ---------- */

function endpoint() {
  const u = new URL(base);
  u.searchParams.set('token', token);
  u.searchParams.set('url', location.href);
  u.searchParams.set('title', document.title);
  u.searchParams.set('actions', Object.keys(actions()).join(','));
  return u.toString();
}

async function onCommand(event) {
  let msg;
  try { msg = JSON.parse(event.data); } catch (e) { return; }
  if (!msg || !msg.id) return;

  const fn = actions()[msg.action];
  let result;
  if (!fn) {
    result = { ok: false, error: 'Страница не знает действие «' + msg.action + '». Доступны: ' + Object.keys(actions()).join(', ') + '.' };
  } else {
    try {
      result = await fn(msg.args || {});
      if (result === undefined) result = { ok: true };
    } catch (err) {
      result = { ok: false, error: String((err && err.message) || err) };
    }
  }

  try {
    await fetch(resultUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-mcp-token': token },
      body: JSON.stringify({ id: msg.id, page: msg.page, result })
    });
  } catch (e) {
    console.warn('HEALME MCP: не удалось отправить результат', e);
  }
}

function connect() {
  clearTimeout(retryTimer);
  try { if (source) source.close(); } catch (e) {}

  source = new EventSource(endpoint());

  source.addEventListener('hello', () => {
    backoff = 1000;
    showBadge(true);
    console.info('HEALME MCP: мост подключён, доступны действия —', Object.keys(actions()).join(', '));
  });
  source.addEventListener('command', onCommand);
  source.onerror = () => {
    showBadge(false);
    try { source.close(); } catch (e) {}
    source = null;
    retryTimer = setTimeout(connect, backoff);
    backoff = Math.min(backoff * 2, 10000);
  };
}

connect();

window.HEALME_MCP_BRIDGE = {
  get connected() { return !!source && source.readyState === 1; },
  actions: () => Object.keys(actions()),
  reconnect: connect,
  get url() { return base; }
};
})();
