// Админ-панель: статистика (агрегации), отделения и койки, пользователи

// Цвета столбцов берутся из CSS-переменных текущей темы (getter читает их в момент рисования)
const COLORS = {
  get primary() { return cssVar('--chart-1'); },
  get secondary() { return cssVar('--chart-2'); },
  get muted() { return cssVar('--chart-3'); },
};
const loaded = new Set(); // вкладки, которые уже загружены
let lastOverview = null; // данные статистики — чтобы перерисовать графики при смене темы без запроса

// Короткое имя для подписи на графике: «Ахметов Арман» → «Ахметов А.»
const shortName = (fullName) => {
  const [surname, name] = fullName.split(' ');
  return name ? `${surname} ${name[0]}.` : surname;
};

const barOptions = (extra = {}) => ({
  responsive: true,
  maintainAspectRatio: false,
  animation: false,
  plugins: { legend: { labels: { boxWidth: 12 } } },
  ...extra,
});

function kpi(label, value, sub) {
  return h('div', { class: 'card kpi' },
    h('div', { class: 'label' }, label),
    h('div', { class: 'value' }, value),
    sub ? h('div', { class: 'small muted' }, sub) : null);
}

// ---------- Статистика ----------
async function loadStats() {
  lastOverview = await api.get('/api/stats/overview');
  renderStats(lastOverview);
}

function renderStats({ doctorLoad, topDiagnoses, bedOccupancy, unacknowledgedAlerts }) {
  const alertsTotal = unacknowledgedAlerts.reduce((s, d) => s + d.total, 0);
  const alertsCritical = unacknowledgedAlerts.reduce((s, d) => s + d.critical, 0);
  const visits = doctorLoad.reduce((s, d) => s + d.total, 0);

  render('kpis',
    kpi('Занятость коек', `${bedOccupancy.summary.percent}%`, `${bedOccupancy.summary.occupied} из ${bedOccupancy.summary.total}`),
    kpi('Непринятые тревоги', alertsTotal, alertsCritical ? `из них критичных: ${alertsCritical}` : 'критичных нет'),
    kpi('Приёмов за 7 дней', visits, `врачей с приёмами: ${doctorLoad.length}`),
    kpi('Самый частый диагноз', topDiagnoses[0]?.code ?? '—', topDiagnoses[0]?.title));

  // 1. Загрузка врачей: столбцы «состоялось» + «запланировано» друг на друге
  drawChart('load', $('load-chart'), {
    type: 'bar',
    data: {
      labels: doctorLoad.map((d) => shortName(d.fullName)),
      datasets: [
        { label: 'Состоялось', data: doctorLoad.map((d) => d.done), backgroundColor: COLORS.primary },
        { label: 'Запланировано', data: doctorLoad.map((d) => d.booked), backgroundColor: COLORS.secondary },
      ],
    },
    options: barOptions({
      scales: { x: { stacked: true }, y: { stacked: true, ticks: { precision: 0 } } },
      plugins: {
        legend: { labels: { boxWidth: 12 } },
        tooltip: { callbacks: { title: (items) => `${doctorLoad[items[0].dataIndex].fullName} (${doctorLoad[items[0].dataIndex].specialty})` } },
      },
    }),
  });

  // 3. Топ диагнозов: горизонтальные столбцы
  drawChart('diagnoses', $('diagnoses-chart'), {
    type: 'bar',
    data: {
      labels: topDiagnoses.map((d) => d.code),
      datasets: [{ label: 'Случаев', data: topDiagnoses.map((d) => d.count), backgroundColor: COLORS.primary }],
    },
    options: barOptions({
      indexAxis: 'y',
      plugins: { legend: { display: false }, tooltip: { callbacks: { title: (items) => `${topDiagnoses[items[0].dataIndex].code} — ${topDiagnoses[items[0].dataIndex].title}` } } },
      scales: { x: { ticks: { precision: 0 } } },
    }),
  });

  // 4. Койки: занято + свободно по отделениям
  const deps = bedOccupancy.departments;
  drawChart('beds', $('beds-chart'), {
    type: 'bar',
    data: {
      labels: deps.map((d) => `${d.name} (${d.percent}%)`),
      datasets: [
        { label: 'Занято', data: deps.map((d) => d.occupied), backgroundColor: COLORS.primary },
        { label: 'Свободно', data: deps.map((d) => d.free), backgroundColor: COLORS.muted },
      ],
    },
    options: barOptions({ scales: { x: { stacked: true }, y: { stacked: true, ticks: { precision: 0 } } } }),
  });

  // 5. Непринятые тревоги — таблица
  render('alerts-table', unacknowledgedAlerts.length
    ? h('table', {},
      h('thead', {}, h('tr', {}, h('th', {}, 'Отделение'), h('th', {}, 'Всего'), h('th', {}, 'Критичных'), h('th', {}, 'Пациентов'), h('th', {}, 'Самая старая'))),
      h('tbody', {}, unacknowledgedAlerts.map((d) => h('tr', {},
        h('td', {}, d.name),
        h('td', {}, d.total),
        h('td', {}, d.critical ? h('span', { class: 'badge badge-critical' }, d.critical) : '0'),
        h('td', {}, d.patients),
        h('td', {}, fmt.ago(d.oldest))))))
    : empty('Все тревоги приняты'));
}

// ---------- Отделения и койки ----------
async function loadDepartments() {
  const { departments } = await api.get('/api/departments');
  render('departments', departments.map((dep) => {
    const beds = dep.wards.flatMap((w) => w.beds);
    const occupied = beds.filter((b) => b.occupied).length;
    return h('div', { class: 'card' },
      h('div', { class: 'card-header' },
        h('div', {}, h('h2', { style: 'margin-bottom:2px' }, dep.name),
          h('div', { class: 'small muted' }, `Заведующий: ${dep.headDoctorId?.fullName ?? '—'}`)),
        h('span', { class: 'badge badge-info' }, `${occupied} / ${beds.length}`)),
      dep.wards.map((ward) => h('div', { class: 'ward' },
        h('div', { class: 'small muted' }, `Палата ${ward.number}`),
        h('div', { class: 'beds' }, ward.beds.map((bed) => (bed.patient
          ? h('button', { class: 'bed occupied', onclick: action(() => showBedPatient(bed.patient, dep, ward, bed)), title: 'Показатели по часам' },
            h('span', { class: 'no' }, `Койка ${bed.no}`), bed.patient.fullName)
          : h('div', { class: 'bed' }, h('span', { class: 'no' }, `Койка ${bed.no}`), h('span', { class: 'muted' }, 'свободна'))))))));
  }));
  // Список отделений для формы «Добавить врача»
  render('d-department', departments.map((d) => h('option', { value: d._id }, d.name)));
}

// 2. Средние показатели пациента по часам (агрегация $dateTrunc)
async function showBedPatient(patient, dep, ward, bed) {
  const [{ patient: full }, series] = await Promise.all([
    api.get(`/api/patients/${patient._id}`),
    api.get(`/api/stats/vitals-hourly/${patient._id}?hours=48`),
  ]);
  render('bed-patient-title',
    h('h2', { style: 'margin-bottom:2px' }, full.fullName),
    h('div', { class: 'small muted' }, `${dep.name}, палата ${ward.number}, койка ${bed.no} · средние показатели по часам за 48 ч`));
  $('bed-patient').classList.remove('hidden');
  renderVitals($('bed-patient-vitals'), series, full.vitalNorms, 'bed');
  scrollToEl($('bed-patient'));
}

// ---------- Пользователи ----------
let me = null; // текущий админ — себя заблокировать или удалить нельзя

async function loadUsers() {
  const role = $('role-filter').value;
  const { users } = await api.get(`/api/auth/users${role ? `?role=${role}` : ''}`);
  render('users', users.length
    ? h('table', {},
      h('thead', {}, h('tr', {}, h('th', {}, 'Логин'), h('th', {}, 'Роль'), h('th', {}, 'ФИО'), h('th', {}, 'Статус'), h('th', {}))),
      h('tbody', {}, users.map((u) => h('tr', {},
        h('td', {}, h('strong', {}, u.login), h('div', { class: 'small muted' }, `с ${fmt.date(u.createdAt)}`)),
        h('td', {}, h('span', { class: `badge ${u.role === 'admin' ? 'badge-critical' : u.role === 'doctor' ? 'badge-info' : ''}` }, LABELS.role[u.role])),
        h('td', {}, u.fullName ?? '—'),
        h('td', {}, u.blocked
          ? h('span', { class: 'badge badge-critical', title: `с ${fmt.dateTime(u.blockedAt)}` }, 'заблокирован')
          : h('span', { class: 'badge badge-ok' }, 'активен')),
        h('td', {}, u._id === me.id
          ? h('span', { class: 'small muted' }, 'это вы')
          : h('div', { class: 'row', style: 'flex-wrap:nowrap' },
            h('button', { class: 'btn btn-outline btn-sm', onclick: action(() => toggleBlock(u)) }, u.blocked ? 'Разблокировать' : 'Заблокировать'),
            h('button', { class: 'btn btn-danger btn-sm', onclick: action(() => removeUser(u)) }, 'Удалить')))))))
    : empty('Пользователей нет'));
}

async function toggleBlock(user) {
  const blocked = !user.blocked;
  if (blocked && !confirm(`Заблокировать ${user.login}? Пользователь не сможет войти, открытые сессии отключатся.`)) return;
  await api.patch(`/api/auth/users/${user._id}/block`, { blocked });
  toast(blocked ? `${user.login} заблокирован` : `${user.login} разблокирован`);
  await loadUsers();
}

async function removeUser(user) {
  const what = user.role === 'patient'
    ? 'Медкарта, приёмы и показания пациента сохранятся, но войти он больше не сможет и заново зарегистрироваться по этому ИИН — тоже.'
    : user.role === 'doctor'
      ? 'Профиль врача и его записи в медкартах сохранятся.'
      : '';
  if (!confirm(`Удалить учётную запись ${user.login}? Это нельзя отменить. ${what}\n\nЕсли доступ нужно закрыть временно — лучше заблокировать.`)) return;
  await api.delete(`/api/auth/users/${user._id}`);
  toast(`Учётная запись ${user.login} удалена`);
  await loadUsers();
}

async function createDoctor(event) {
  event.preventDefault();
  const form = event.target;
  const body = Object.fromEntries(new FormData(form).entries());
  await api.post('/api/doctors', body);
  toast(`Врач ${body.fullName} добавлен, логин: ${body.login.toLowerCase()}`);
  form.reset();
  await loadUsers();
}

// ---------- Запуск ----------
const LOADERS = { 'stats-tab': loadStats, 'departments-tab': loadDepartments, 'users-tab': () => Promise.all([loadUsers(), loadDepartments()]) };

function openTab(tabId) {
  if (loaded.has(tabId)) return;
  loaded.add(tabId);
  action(LOADERS[tabId])();
}

(async () => {
  me = await initPage('admin');
  initTabs(openTab);
  // Сменили тему — перекрашиваем столбцы статистики (данные уже есть, запрос не нужен)
  uiSettings.onChange(() => { if (lastOverview) renderStats(lastOverview); });
  // Тревоги в реальном времени: новая или принятая тревога → обновить статистику
  // (не чаще раза в 2 секунды — при работающем симуляторе события идут потоком)
  subscribeAlerts(debounce(() => { if (lastOverview) action(loadStats)(); }, 2000));
  $('role-filter').addEventListener('change', action(loadUsers));
  $('doctor-form').addEventListener('submit', action(createDoctor));
  $('bed-patient-close').addEventListener('click', () => $('bed-patient').classList.add('hidden'));
  openTab('stats-tab');
})();
