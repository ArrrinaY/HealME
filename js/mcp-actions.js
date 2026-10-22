/* HEALME MCP actions
 * Отдельные функции страницы, которые MCP-сервер вызывает через SSE-мост
 * (js/mcp-bridge.js): открыть форму, выбрать день, вписать имя и email,
 * поставить согласие, нажать кнопку, прочитать состояние.
 * Каждая функция возвращает JSON-объект; при ошибке бросает Error с текстом,
 * который MCP-сервер покажет AI-клиенту.
 */
(function () {
'use strict';

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));
const sleep = ms => new Promise(r => setTimeout(r, ms));
const txt = sel => (($(sel) && $(sel).textContent) || '').trim();

async function waitFor(sel, timeout = 8000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeout) {
    const el = $(sel);
    if (el) return el;
    await sleep(40);
  }
  throw new Error('Не дождались элемента ' + sel);
}

// Первый рендер происходит после готовности IndexedDB (миграция + чтение).
async function ready() {
  if (window.HM_DB && window.HM_DB.ready) await window.HM_DB.ready;
  await waitFor('#app > *', 10000);
}

/* ---------- психологи и экраны ---------- */

function findPsy(query) {
  const list = window.PSY || [];
  const q = String(query || '').trim().toLowerCase();
  const p = list.find(x => x.id.toLowerCase() === q)
    || list.find(x => x.name.toLowerCase() === q)
    || (q.length >= 3 ? list.find(x => x.name.toLowerCase().includes(q)) : null);
  if (!p) throw new Error('Психолог «' + query + '» не найден. Доступны: ' + list.map(x => x.id + ' (' + x.name + ')').join(', ') + '.');
  return p;
}

const psyBrief = p => ({ id: p.id, name: p.name, role: p.role, price: p.price, formats: p.fmt });

async function gotoTime(p) {
  const route = '#/time/' + p.id;
  if (location.hash.replace(/\?.*$/, '') !== route) location.hash = route;
  await waitFor('[data-act="day"]');
}

function dayValues() {
  return $$('[data-act="day"]').map(el => el.dataset.v);
}

function freeSlots() {
  return $$('.sl:not([disabled])').map(el => el.dataset.v);
}

/* ---------- работа с полями формы ---------- */

const FIELDS = { name: '#fn', email: '#fm', comment: '#fcm' };

// Приложение читает .value напрямую, но слушатель input убирает подсветку ошибок —
// поэтому выставляем значение через нативный сеттер и шлём событие input.
function setValue(sel, value) {
  const el = $(sel);
  if (!el) throw new Error('Поле ' + sel + ' не найдено — сначала откройте форму (open_form).');
  const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, value == null ? '' : String(value));
  el.dispatchEvent(new Event('input', { bubbles: true }));
  el.dispatchEvent(new Event('change', { bubbles: true }));
  return el.value;
}

function checkConsent(checked) {
  const box = $('#fk');
  if (!box) throw new Error('Флажок согласия не найден — сначала откройте форму (open_form).');
  if (box.checked !== !!checked) {
    box.checked = !!checked;
    box.dispatchEvent(new Event('change', { bubbles: true }));
  }
  return box.checked;
}

function readForm() {
  return {
    route: location.hash,
    open: !!$('#fn'),
    name: $('#fn') ? $('#fn').value : null,
    email: $('#fm') ? $('#fm').value : null,
    comment: $('#fcm') ? $('#fcm').value : null,
    consent: $('#fk') ? $('#fk').checked : null,
    errors: {
      name: txt('#f-n .em'),
      email: txt('#f-m .em'),
      consent: txt('#e-k'),
      general: txt('#e-g')
    }
  };
}

function validationError() {
  const e = readForm().errors;
  return e.general || e.name || e.email || e.consent || '';
}

/* ---------- действия ---------- */

const A = {};

A.status = async () => {
  await ready();
  return {
    ok: true,
    route: location.hash,
    formOpen: !!$('#fn'),
    timeScreen: !!$('[data-act="day"]'),
    psychologists: (window.PSY || []).length,
    actions: Object.keys(A)
  };
};

A.list_psychologists = async () => {
  await ready();
  const list = (window.PSY || []).map(p => ({
    id: p.id, name: p.name, role: p.role, experienceYears: p.exp, price: p.price,
    formats: p.fmt, tags: p.tags, rating: p.rating, reviewsCount: p.count
  }));
  return { ok: true, count: list.length, psychologists: list };
};

A.get_free_slots = async ({ psychologist } = {}) => {
  await ready();
  const p = findPsy(psychologist);
  await gotoTime(p);
  const days = [];
  for (const d of dayValues()) {
    $('[data-act="day"][data-v="' + d + '"]').click();
    await sleep(30);
    const slots = freeSlots();
    if (slots.length) days.push({ day: d, freeSlots: slots });
  }
  return {
    ok: true,
    psychologist: psyBrief(p),
    days,
    note: 'Расписание на ближайшие 14 дней, начиная с завтрашнего. Занятые времена не включены.'
  };
};

A.select_day = async ({ day } = {}) => {
  await ready();
  const days = dayValues();
  if (!days.length) throw new Error('Экран выбора времени не открыт — сначала вызовите open_form.');
  const chosen = String(day || days[0]);
  if (!days.includes(chosen)) throw new Error('Дата ' + chosen + ' недоступна. Доступны: ' + days.join(', ') + '.');
  $('[data-act="day"][data-v="' + chosen + '"]').click();
  await sleep(30);
  return { ok: true, day: chosen, freeSlots: freeSlots() };
};

A.select_time = async ({ time } = {}) => {
  await ready();
  if (!$('[data-act="day"]')) throw new Error('Экран выбора времени не открыт — сначала вызовите open_form.');
  const free = freeSlots();
  const chosen = time ? String(time) : free[0];
  if (!chosen) throw new Error('На выбранный день свободных слотов нет — выберите другой день (select_day).');
  if (!free.includes(chosen)) throw new Error('Слот ' + chosen + ' занят или недоступен. Свободны: ' + (free.join(', ') || 'нет') + '.');
  $('[data-act="slot"][data-v="' + chosen + '"]').click();
  await sleep(30);
  return { ok: true, time: chosen, freeSlots: free };
};

A.click_next = async () => {
  await ready();
  const btn = $('[data-act="next"]');
  if (!btn) throw new Error('Кнопка «Продолжить запись» не найдена — откройте экран времени (open_form).');
  if (btn.disabled) throw new Error('Сначала выберите время (select_time).');
  btn.click();
  await waitFor('#fn');
  return { ok: true, form: readForm() };
};

A.open_form = async ({ psychologist, day, time } = {}) => {
  await ready();
  const p = findPsy(psychologist);
  await gotoTime(p);

  // Приложение не разрешает клиенту две встречи в одно время, поэтому
  // при автоподборе пропускаем слоты, уже занятые его будущими записями.
  const mine = (window.HM_DB && window.HM_DB.get('b', [])) || [];
  const takenByMe = (d, t) => mine.some(b =>
    b.st === 'ok' && b.day === d && b.t === t &&
    new Date(b.day + 'T' + b.t + ':00').getTime() >= Date.now()
  );

  const days = dayValues();
  if (!days.length) throw new Error('Не удалось открыть экран выбора времени — обновите страницу HEALME.');

  const pickDay = async d => {
    $('[data-act="day"][data-v="' + d + '"]').click();
    await sleep(30);
    return freeSlots();
  };

  let chosenDay = day ? String(day) : null;
  let chosenTime = time ? String(time) : null;
  let free = [];

  if (chosenDay) {
    if (!days.includes(chosenDay)) throw new Error('Дата ' + chosenDay + ' недоступна. Доступны: ' + days.join(', ') + '.');
    free = (await pickDay(chosenDay)).filter(t => !takenByMe(chosenDay, t));
    if (chosenTime) {
      if (takenByMe(chosenDay, chosenTime)) throw new Error('У клиента уже есть запись на ' + chosenDay + ' ' + chosenTime + ' — выберите другое время.');
      if (!free.includes(chosenTime)) throw new Error('Слот ' + chosenTime + ' на ' + chosenDay + ' занят. Свободны: ' + (free.join(', ') || 'нет') + '.');
    } else if (!free.length) {
      throw new Error('На ' + chosenDay + ' нет свободного времени. Доступны дни: ' + days.join(', ') + '.');
    } else {
      chosenTime = free[0];
    }
  } else {
    for (const d of days) {
      const slots = (await pickDay(d)).filter(t => !takenByMe(d, t));
      if (!slots.length) continue;
      if (chosenTime && !slots.includes(chosenTime)) { free = slots; continue; }
      chosenDay = d;
      free = slots;
      if (!chosenTime) chosenTime = slots[0];
      break;
    }
    if (!chosenDay || !chosenTime) {
      throw new Error(chosenTime
        ? 'Время ' + chosenTime + ' занято во все ближайшие 14 дней — выберите другое время.'
        : 'У психолога нет свободных слотов на ближайшие 14 дней.');
    }
    chosenTime = String(chosenTime);
  }

  $('[data-act="slot"][data-v="' + chosenTime + '"]').click();
  await sleep(30);
  $('[data-act="next"]').click();
  await waitFor('#fn');

  return { ok: true, psychologist: psyBrief(p), day: chosenDay, time: chosenTime, form: readForm() };
};

A.fill_form = async ({ name, email, comment, consent } = {}) => {
  await ready();
  await waitFor('#fn');
  if (name !== undefined) setValue('#fn', name);
  if (email !== undefined) setValue('#fm', email);
  if (comment !== undefined) setValue('#fcm', comment);
  if (consent !== undefined) checkConsent(consent);
  return { ok: true, form: readForm() };
};

A.set_field = async ({ field, value } = {}) => {
  await ready();
  if (field === 'consent') {
    checkConsent(value === true || value === 'true' || value === '1' || value === 'on');
    return { ok: true, form: readForm() };
  }
  const sel = FIELDS[field];
  if (!sel) throw new Error('Неизвестное поле «' + field + '». Доступны: name, email, comment, consent.');
  setValue(sel, value);
  return { ok: true, form: readForm() };
};

A.read_form = async () => {
  await ready();
  return { ok: true, form: readForm() };
};

A.click_submit = async () => {
  await ready();
  if (!$('#fn')) throw new Error('Форма не открыта — сначала вызовите open_form.');
  $('[data-act="submit"]').click();

  const t0 = Date.now();
  while (Date.now() - t0 < 8000) {
    await sleep(60);
    const hash = location.hash;
    if (hash.startsWith('#/done/ok')) {
      const bookingId = (hash.match(/b=([^&]+)/) || [])[1] || null;
      const list = (window.HM_DB && window.HM_DB.get('b', [])) || [];
      const b = list.find(x => x.id === bookingId) || null;
      return {
        ok: true,
        submitted: true,
        bookingId,
        route: hash,
        booking: b ? {
          id: b.id,
          psychologist: ((window.PSY || []).find(p => p.id === b.pid) || {}).name || b.pid,
          day: b.day,
          time: b.t,
          client: b.name,
          email: b.mail,
          status: b.st
        } : null
      };
    }
    if (hash.startsWith('#/done/')) return { ok: false, error: 'Неожиданный экран: ' + hash, form: readForm() };

    const err = validationError();
    if (err) return { ok: false, error: err, stage: 'validation', form: readForm() };

    const md = $('.md h3');
    if (md) return { ok: false, error: md.textContent.trim(), stage: 'conflict', form: readForm() };
  }
  return { ok: false, error: 'Не удалось подтвердить запись (таймаут).', form: readForm() };
};

A.list_bookings = async () => {
  await ready();
  const raw = (window.HM_DB && window.HM_DB.get('b', [])) || [];
  const names = Object.fromEntries((window.PSY || []).map(p => [p.id, p.name]));
  const list = raw.map(b => ({
    id: b.id,
    psychologist: names[b.pid] || b.pid,
    day: b.day,
    time: b.t,
    client: b.name,
    email: b.mail,
    status: b.st === 'cancelled' ? 'отменена' : (new Date(b.day + 'T' + b.t + ':00').getTime() < Date.now() ? 'прошла' : 'предстоит'),
    comment: b.cm || '',
    moves: b.moves || 0,
    review: b.review ? { rating: b.review.r, text: b.review.txt } : null
  })).sort((a, b) => (a.day + a.time).localeCompare(b.day + b.time));
  return { ok: true, count: list.length, bookings: list };
};

window.HEALME_MCP_ACTIONS = A;
})();
