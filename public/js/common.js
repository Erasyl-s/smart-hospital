// Общие функции для всех страниц: запросы к API, создание элементов, форматирование,
// проверка входа и шапка страницы.
//
// Безопасность (XSS): данные из БД (имена, жалобы и т.д.) никогда не вставляются через innerHTML.
// Функция h() создаёт элементы через document.createElement и добавляет текст как текст,
// поэтому строка вида «<script>…</script>» в имени пациента отобразится буквами, а не выполнится.

const HOSPITAL_TZ = 'Asia/Almaty';

// ---------- Запросы к API ----------
// Cookie с токеном браузер отправляет сам (тот же домен), заголовок Authorization не нужен
async function apiRequest(method, url, body) {
  const res = await fetch(url, {
    method,
    headers: body === undefined ? {} : { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  let data = null;
  try {
    data = await res.json();
  } catch {
    // ответ без JSON
  }
  // Сессия истекла — отправляем на вход (кроме самой страницы входа, иначе будет бесконечная перезагрузка)
  if (res.status === 401 && location.pathname !== '/login') {
    location.href = '/login';
    throw new Error('Требуется вход');
  }
  // Админ заблокировал учётку, пока страница была открыта — на вход с объяснением
  if (res.status === 403 && data?.code === 'blocked' && location.pathname !== '/login') {
    location.href = '/login?blocked=1';
    throw new Error(data.error);
  }
  if (!res.ok) {
    const details = data?.details ? `: ${data.details.join('; ')}` : '';
    const err = new Error((data?.error || `Ошибка ${res.status}`) + details);
    err.status = res.status;
    throw err;
  }
  return data;
}

const api = {
  get: (url) => apiRequest('GET', url),
  post: (url, body = {}) => apiRequest('POST', url, body),
  patch: (url, body = {}) => apiRequest('PATCH', url, body),
  delete: (url) => apiRequest('DELETE', url),
};

// ---------- Создание элементов ----------
// h('button', { class: 'btn', onclick: fn }, 'Текст') → <button class="btn">Текст</button>
function h(tag, attrs, ...children) {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs || {})) {
    if (value === null || value === undefined || value === false) continue;
    if (key === 'class') el.className = value;
    else if (key.startsWith('on')) el.addEventListener(key.slice(2), value);
    else if (key === 'value') el.value = value;
    else el.setAttribute(key, value === true ? '' : value);
  }
  for (const child of children.flat(Infinity)) {
    if (child === null || child === undefined || child === false) continue;
    el.append(child instanceof Node ? child : String(child)); // строка добавляется как текст
  }
  return el;
}

// Заменить содержимое элемента
function render(target, ...children) {
  const el = typeof target === 'string' ? document.getElementById(target) : target;
  el.replaceChildren(...children.flat(Infinity).filter((c) => c !== null && c !== undefined && c !== false));
  return el;
}

const $ = (id) => document.getElementById(id);
const empty = (text) => h('div', { class: 'empty' }, text);

// ---------- Уведомления ----------
function toast(text, type = 'ok') {
  let box = document.querySelector('.toast-box');
  if (!box) {
    box = h('div', { class: 'toast-box' });
    document.body.append(box);
  }
  const el = h('div', { class: `toast ${type}` }, text);
  box.append(el);
  setTimeout(() => el.remove(), 4000);
}

// Обёртка для обработчиков: показывает ошибку уведомлением и блокирует кнопку на время запроса
function action(fn) {
  return async (event) => {
    const button = event?.currentTarget instanceof HTMLButtonElement ? event.currentTarget : null;
    if (button) button.disabled = true;
    try {
      await fn(event);
    } catch (err) {
      toast(err.message, 'error');
    } finally {
      if (button) button.disabled = false;
    }
  };
}

// ---------- Форматирование (всегда в часовом поясе больницы) ----------
const fmt = {
  date: (d) => new Date(d).toLocaleDateString('ru-RU', { timeZone: HOSPITAL_TZ }),
  time: (d) => new Date(d).toLocaleTimeString('ru-RU', { timeZone: HOSPITAL_TZ, hour: '2-digit', minute: '2-digit' }),
  dateTime: (d) => `${fmt.date(d)} ${fmt.time(d)}`,
  weekday: (d) => new Date(d).toLocaleDateString('ru-RU', { timeZone: HOSPITAL_TZ, weekday: 'short', day: 'numeric', month: 'long' }),
  // «5 мин назад»
  ago(d) {
    const min = Math.round((Date.now() - new Date(d)) / 60000);
    if (min < 1) return 'только что';
    if (min < 60) return `${min} мин назад`;
    if (min < 24 * 60) return `${Math.floor(min / 60)} ч назад`;
    return fmt.dateTime(d);
  },
  age(birthDate) {
    const b = new Date(birthDate);
    const now = new Date();
    let age = now.getFullYear() - b.getFullYear();
    if (now < new Date(now.getFullYear(), b.getMonth(), b.getDate())) age--;
    return age;
  },
};

// Сегодняшняя дата больницы в формате ГГГГ-ММ-ДД (для <input type="date">)
function todayISO() {
  return new Intl.DateTimeFormat('en-CA', { timeZone: HOSPITAL_TZ }).format(new Date());
}

// ---------- Подписи ----------
const LABELS = {
  role: { patient: 'Пациент', doctor: 'Врач', admin: 'Администратор' },
  status: { booked: 'Запланирован', done: 'Состоялся', cancelled: 'Отменён' },
  statusBadge: { booked: 'badge-info', done: 'badge-ok', cancelled: '' },
  alertType: {
    pulse_high: 'Высокий пульс',
    pulse_low: 'Низкий пульс',
    temp_high: 'Высокая температура',
    temp_low: 'Низкая температура',
    spo2_low: 'Низкая сатурация SpO₂',
  },
  alertUnit: { pulse_high: 'уд/мин', pulse_low: 'уд/мин', temp_high: '°C', temp_low: '°C', spo2_low: '%' },
  level: { warning: 'Предупреждение', critical: 'Критично' },
};

const statusBadge = (status) => h('span', { class: `badge ${LABELS.statusBadge[status]}` }, LABELS.status[status]);
const levelBadge = (level) => h('span', { class: `badge badge-${level}` }, LABELS.level[level]);

// Запись медкарты (визит): дата, врач, жалобы, диагнозы, назначения, анализы
function recordView(r) {
  return h('div', { class: 'record' },
    h('div', { class: 'row', style: 'justify-content:space-between' },
      h('strong', {}, fmt.date(r.visitDate)),
      h('span', { class: 'muted small' }, `${r.doctorId?.fullName ?? ''}, ${r.doctorId?.specialty ?? ''}`)),
    r.complaints ? h('p', { class: 'small' }, h('span', { class: 'muted' }, 'Жалобы: '), r.complaints) : null,
    h('div', {}, r.diagnoses.map((d) => h('div', {},
      h('span', { class: 'badge badge-info' }, d.code), ' ', d.title, d.primary ? h('span', { class: 'muted small' }, ' (основной)') : null))),
    r.prescriptions.length
      ? h('ul', { class: 'small' }, r.prescriptions.map((p) => h('li', {}, `${p.drug} ${p.dose} — ${p.perDay} р/день, ${p.days} дн.`)))
      : null,
    r.labResults.length
      ? h('ul', { class: 'small muted' }, r.labResults.map((l) => h('li', {}, `${l.test}: ${l.value} ${l.unit ?? ''} (норма ${l.normRange ?? '—'})`)))
      : null);
}

// ---------- Вход и шапка ----------
const HOME = { patient: '/patient', doctor: '/doctor', admin: '/admin' };

// Проверяет, что пользователь вошёл и у него нужная роль. Иначе — на вход или на свою страницу
async function initPage(role) {
  const { user } = await api.get('/api/auth/me');
  if (user.role !== role) {
    location.href = HOME[user.role];
    throw new Error('Чужая страница');
  }
  renderUserbox(user);
  return user;
}

function renderUserbox(user) {
  const name = user.profile?.fullName || user.login;
  render('userbox',
    displaySettingsButton(),
    user.role === 'doctor' ? telegramButton() : null,
    h('button', { class: 'btn-link', title: 'Профиль и смена пароля', onclick: () => openProfile(user) },
      h('strong', {}, name)),
    h('span', { class: 'muted' }, `· ${LABELS.role[user.role]}`),
    h('button', { class: 'btn btn-outline btn-sm', onclick: logout }, 'Выйти'));
}

// ---------- Тревоги в реальном времени (Server-Sent Events) ----------
// Сервер узнаёт о новой или принятой тревоге из Change Stream MongoDB и сразу шлёт сигнал сюда.
// onEvent({ kind: 'created' | 'acknowledged', alertId, patientId, level }) — вызывается на каждое событие;
// onStatus(true/false) — поток подключён / оборвался (EventSource переподключается сам)
function subscribeAlerts(onEvent, onStatus = () => {}) {
  if (!('EventSource' in window)) return null; // очень старый браузер — остаётся обычный опрос
  const source = new EventSource('/api/alerts/stream');
  source.addEventListener('ready', () => onStatus(true));
  source.addEventListener('alert', (e) => onEvent(JSON.parse(e.data)));
  source.addEventListener('error', () => onStatus(false));
  return source;
}

// «Схлопывает» частые вызовы в один: если за ms пришло пять событий — fn выполнится один раз
function debounce(fn, ms) {
  let timer = null;
  return (...args) => {
    clearTimeout(timer);
    timer = setTimeout(() => fn(...args), ms);
  };
}

// ---------- Настройки отображения: тёмная тема, размер текста, контраст ----------
// Сами настройки хранит и применяет js/theme.js (window.uiSettings), здесь — только окно

const prefersReducedMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;

// Прокрутка к элементу: плавно, если пользователь не просил систему уменьшить движение
function scrollToEl(el) {
  el.scrollIntoView({ behavior: prefersReducedMotion() ? 'auto' : 'smooth', block: 'start' });
}

function displaySettingsButton() {
  return h('button', {
    class: 'btn btn-outline btn-sm',
    type: 'button',
    title: 'Настройки отображения: тёмная тема, размер текста, версия для слабовидящих',
    'aria-label': 'Настройки отображения',
    onclick: openDisplaySettings,
  }, 'Аа');
}

let switchCounter = 0;
function switchRow(label, hint, checked, onChange) {
  const id = `sw-${++switchCounter}`;
  return h('label', { class: 'switch-row', for: id },
    h('span', {}, label, hint ? h('span', { class: 'small muted', style: 'display:block' }, hint) : null),
    h('input', { id, type: 'checkbox', role: 'switch', class: 'switch', checked, onchange: (e) => onChange(e.target.checked) }));
}

function openDisplaySettings() {
  const dialog = h('dialog', { class: 'profile-dialog', 'aria-label': 'Настройки отображения' });
  const close = () => { dialog.close(); dialog.remove(); };

  function fill() {
    const s = uiSettings.get();
    const scaleValue = h('strong', {}, `${s.scale}%`);
    render(dialog,
      h('div', { class: 'card-header' },
        h('h2', { style: 'margin:0' }, 'Отображение'),
        h('button', { class: 'btn btn-outline btn-sm', type: 'button', onclick: close }, 'Закрыть')),

      switchRow('Тёмная тема', s.theme === 'system' ? 'Сейчас — как в системе' : null,
        s.resolvedTheme === 'dark', (on) => { uiSettings.set({ theme: on ? 'dark' : 'light' }); fill(); }),

      h('div', { style: 'padding:10px 0' },
        h('label', { for: 'scale-range', style: 'color:var(--text);font-size:0.9375rem' }, 'Размер текста: ', scaleValue),
        h('input', {
          id: 'scale-range', type: 'range', min: 100, max: 150, step: 10, value: s.scale,
          oninput: (e) => {
            uiSettings.set({ scale: Number(e.target.value) });
            scaleValue.textContent = `${e.target.value}%`;
          },
        }),
        h('div', { class: 'range-scale' }, h('span', {}, 'А'), h('span', { style: 'font-size:1.25rem' }, 'А'))),

      switchRow('Высокий контраст', 'Версия для слабовидящих: чёрный и белый, толстые рамки, подчёркнутые ссылки',
        s.contrast, (on) => { uiSettings.set({ contrast: on }); fill(); }),

      h('hr'),
      h('div', { class: 'row', style: 'justify-content:space-between' },
        h('span', { class: 'small muted' }, 'Настройки сохраняются в этом браузере'),
        h('button', { class: 'btn btn-outline btn-sm', type: 'button', onclick: () => { uiSettings.reset(); fill(); } }, 'Сбросить')));
  }

  fill();
  dialog.addEventListener('cancel', close); // Esc
  document.body.append(dialog);
  dialog.showModal();
}

// ---------- Telegram-уведомления для врача ----------
// Кнопка видна, только если на сервере настроен бот. «✓ Telegram» — уже подключён

function telegramButton() {
  const btn = h('button', { class: 'btn btn-outline btn-sm hidden', type: 'button', id: 'tg-btn', onclick: openTelegram }, 'Telegram');
  refreshTelegramButton(btn);
  return btn;
}

async function refreshTelegramButton(btn = $('tg-btn')) {
  const status = await api.get('/api/telegram/status').catch(() => null);
  if (!btn) return status;
  if (!status?.botAvailable) {
    btn.classList.add('hidden');
    return status;
  }
  btn.classList.remove('hidden');
  btn.classList.toggle('btn-outline', !status.linked); // подключён — кнопка залита цветом
  btn.textContent = status.linked ? '✓ Telegram' : 'Telegram';
  btn.title = status.linked ? 'Уведомления в Telegram подключены' : 'Подключить уведомления о тревогах в Telegram';
  return status;
}

async function openTelegram() {
  const dialog = h('dialog', { class: 'profile-dialog', 'aria-label': 'Уведомления в Telegram' });
  let poll = null;
  const close = () => { clearInterval(poll); dialog.close(); dialog.remove(); };
  const header = () => h('div', { class: 'card-header' },
    h('h2', { style: 'margin:0' }, 'Уведомления в Telegram'),
    h('button', { class: 'btn btn-outline btn-sm', type: 'button', onclick: close }, 'Закрыть'));

  async function show() {
    clearInterval(poll);
    const status = await refreshTelegramButton();

    if (status.linked) {
      render(dialog, header(),
        h('p', {}, '✅ Telegram подключён', status.linkedAt ? ` ${fmt.dateTime(status.linkedAt)}` : '', '.'),
        h('p', { class: 'small muted' },
          'Критичные тревоги по пациентам вашего отделения приходят в Telegram. Тревогу можно принять прямо там — кнопкой «Принять». ',
          'В сообщениях только палата, койка и показатель, без ФИО пациента.'),
        h('button', {
          class: 'btn btn-danger', type: 'button',
          onclick: action(async () => { await api.delete('/api/telegram/link'); toast('Telegram отключён'); await show(); }),
        }, 'Отключить'));
      return;
    }

    // Одноразовая ссылка: действует 10 минут и срабатывает один раз
    const { url } = await api.post('/api/telegram/link');
    render(dialog, header(),
      h('p', {}, 'Получайте критичные тревоги вашего отделения в Telegram и принимайте их прямо оттуда.'),
      h('ol', { class: 'small', style: 'padding-left:18px' },
        h('li', {}, 'Нажмите «Открыть Telegram» (на компьютере откроется Telegram Desktop или веб-версия).'),
        h('li', {}, 'В чате с ботом нажмите «Start» / «Запустить».'),
        h('li', {}, 'Это окно само покажет, что всё подключено.')),
      h('a', { class: 'btn', href: url, target: '_blank', rel: 'noopener' }, 'Открыть Telegram'),
      h('p', { class: 'small muted', style: 'margin-top:12px' }, 'Ссылка одноразовая и действует 10 минут — никому её не пересылайте.'));

    // Ждём, пока врач нажмёт Start в Telegram: раз в 3 секунды спрашиваем статус
    poll = setInterval(async () => {
      const s = await api.get('/api/telegram/status').catch(() => null);
      if (s?.linked) {
        toast('Telegram подключён');
        await show();
      }
    }, 3000);
  }

  dialog.addEventListener('cancel', close);
  document.body.append(dialog);
  dialog.showModal();
  try {
    await show();
  } catch (err) {
    render(dialog, header(), h('div', { class: 'message error' }, err.message));
  }
}

// ---------- Окно «Профиль»: личные данные и смена пароля ----------
function field(label, attrs) {
  const id = `pf-${attrs.name}`;
  return h('div', { class: 'field' }, h('label', { for: id }, label), h('input', { id, ...attrs }));
}

function openProfile(user) {
  const p = user.profile;
  const dialog = h('dialog', { class: 'profile-dialog' });
  const close = () => { dialog.close(); dialog.remove(); };

  // Форма личных данных: пациент — ФИО и контакты, врач — ФИО, у админа профиля нет
  let profileForm = null;
  if (user.role === 'patient' || user.role === 'doctor') {
    profileForm = h('form', { class: 'stack' },
      h('h3', {}, 'Личные данные'),
      field('ФИО', { name: 'fullName', value: p.fullName, required: true, minlength: 2, maxlength: 150 }),
      user.role === 'patient' ? [
        field('Телефон', { name: 'phone', type: 'tel', value: p.contacts?.phone ?? '', maxlength: 200 }),
        field('Email', { name: 'email', type: 'email', value: p.contacts?.email ?? '', maxlength: 200 }),
        field('Адрес', { name: 'address', value: p.contacts?.address ?? '', maxlength: 200 }),
        h('p', { class: 'small muted' }, `ИИН ${p.iin} — это ваш логин, изменить его нельзя.`),
      ] : h('p', { class: 'small muted' }, `${p.specialty}, кабинет ${p.cabinet ?? '—'}. Отделение и расписание меняет администратор.`),
      h('button', { class: 'btn', type: 'submit' }, 'Сохранить'));

    profileForm.addEventListener('submit', action(async (event) => {
      event.preventDefault();
      const body = Object.fromEntries(new FormData(profileForm).entries());
      const url = user.role === 'patient' ? '/api/patients/me' : '/api/doctors/me';
      const res = await api.patch(url, body);
      user.profile = { ...user.profile, ...(res.patient ?? res.doctor) };
      renderUserbox(user); // новое ФИО сразу в шапке
      toast('Данные сохранены');
    }));
  }

  // Форма смены пароля — для всех ролей
  const passwordForm = h('form', { class: 'stack' },
    h('h3', {}, 'Смена пароля'),
    field('Текущий пароль', { name: 'currentPassword', type: 'password', required: true, autocomplete: 'current-password' }),
    field('Новый пароль (не короче 8 символов)', { name: 'newPassword', type: 'password', required: true, minlength: 8, autocomplete: 'new-password' }),
    field('Повторите новый пароль', { name: 'repeatPassword', type: 'password', required: true, minlength: 8, autocomplete: 'new-password' }),
    h('button', { class: 'btn', type: 'submit' }, 'Сменить пароль'));

  passwordForm.addEventListener('submit', action(async (event) => {
    event.preventDefault();
    const { currentPassword, newPassword, repeatPassword } = Object.fromEntries(new FormData(passwordForm).entries());
    if (newPassword !== repeatPassword) throw new Error('Новые пароли не совпадают');
    await api.patch('/api/auth/password', { currentPassword, newPassword });
    passwordForm.reset();
    toast('Пароль изменён');
  }));

  dialog.append(
    h('div', { class: 'card-header' },
      h('div', {}, h('h2', { style: 'margin:0' }, 'Профиль'),
        h('div', { class: 'small muted' }, `${LABELS.role[user.role]} · ${user.role === 'patient' ? 'ИИН' : 'логин'} ${user.login}`)),
      h('button', { class: 'btn btn-outline btn-sm', type: 'button', onclick: close }, 'Закрыть')),
    profileForm,
    profileForm ? h('hr') : null,
    passwordForm);
  dialog.addEventListener('cancel', close); // клавиша Esc
  document.body.append(dialog);
  dialog.showModal();
}

async function logout() {
  await api.post('/api/auth/logout');
  location.href = '/login';
}

// Переключение вкладок: кнопки .tab с data-tab="id секции"
function initTabs(onChange) {
  const tabs = document.querySelectorAll('.tab');
  tabs.forEach((tab) => tab.addEventListener('click', () => {
    tabs.forEach((t) => {
      t.classList.toggle('active', t === tab);
      $(t.dataset.tab).classList.toggle('hidden', t !== tab);
    });
    onChange?.(tab.dataset.tab);
  }));
}
