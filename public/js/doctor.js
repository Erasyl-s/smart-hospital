// Кабинет врача: тревоги, записи на сегодня, мои пациенты, карточка пациента, запись о визите

let patients = [];
let currentPatient = null; // открытая карточка
let visitAppointment = null; // приём, к которому относится форма визита (или null)
let cardHours = 24;

// ---------- Тревоги ----------
function alertView(alert, { showPatient = true } = {}) {
  const acknowledged = Boolean(alert.acknowledgedAt);
  return h('div', { class: `list-item alert-item ${alert.level}` },
    h('div', {},
      h('div', {}, levelBadge(alert.level), ' ', h('strong', {}, LABELS.alertType[alert.type]),
        `: ${alert.value} ${LABELS.alertUnit[alert.type]}`),
      showPatient && alert.patientId
        ? h('div', {}, h('button', { class: 'btn-link', onclick: action(() => openPatient(alert.patientId._id)) }, alert.patientId.fullName),
          alert.patientId.bed ? h('span', { class: 'small muted' }, ` · палата ${alert.patientId.bed.ward}, койка ${alert.patientId.bed.bedNo}`) : null)
        : null,
      h('div', { class: 'small muted' }, fmt.ago(alert.createdAt),
        acknowledged ? ` · принята ${alert.acknowledgedBy?.fullName ?? ''} ${fmt.time(alert.acknowledgedAt)}` : '')),
    acknowledged ? null : h('button', { class: 'btn btn-sm', onclick: action(() => acknowledge(alert._id)) }, 'Принять'));
}

async function loadAlerts() {
  const { alerts } = await api.get('/api/alerts/active');
  render('alerts', alerts.length ? alerts.map((a) => alertView(a)) : empty('Активных тревог нет'));
}

async function acknowledge(alertId) {
  await api.patch(`/api/alerts/${alertId}/acknowledge`);
  toast('Тревога принята');
  await Promise.all([loadAlerts(), currentPatient ? loadCardAlerts() : null]);
}

// ---------- Записи на сегодня ----------
async function loadToday() {
  const { appointments } = await api.get('/api/doctors/me/today');
  render('today', appointments.length
    ? h('table', {},
      h('thead', {}, h('tr', {}, h('th', {}, 'Время'), h('th', {}, 'Пациент'), h('th', {}, 'Статус'), h('th', {}))),
      h('tbody', {}, appointments.map((a) => h('tr', {},
        h('td', {}, h('strong', {}, fmt.time(a.startsAt))),
        h('td', {},
          h('button', { class: 'btn-link', onclick: action(() => openPatient(a.patientId._id)) }, a.patientId.fullName),
          h('div', { class: 'small muted' }, `${fmt.age(a.patientId.birthDate)} лет${a.reason ? ` · ${a.reason}` : ''}`)),
        h('td', {}, statusBadge(a.status)),
        h('td', {}, a.status === 'booked'
          ? h('button', { class: 'btn btn-sm', onclick: action(() => startVisit(a)) }, 'Провести приём')
          : null)))))
    : empty('На сегодня записей нет'));
}

// ---------- Мои пациенты ----------
async function loadPatients() {
  ({ patients } = await api.get('/api/doctors/me/patients'));
  renderPatients();
}

function renderPatients() {
  const q = $('patient-filter').value.trim().toLowerCase();
  const list = patients.filter((p) => p.fullName.toLowerCase().includes(q));
  render('patients', list.length
    ? h('table', {},
      h('thead', {}, h('tr', {}, h('th', {}, 'ФИО'), h('th', {}, 'Возраст'), h('th', {}, 'Визитов'), h('th', {}, 'Последний визит'), h('th', {}))),
      h('tbody', {}, list.map((p) => h('tr', { class: 'clickable', onclick: action(() => openPatient(p._id)) },
        h('td', {}, p.fullName),
        h('td', {}, fmt.age(p.birthDate)),
        h('td', {}, p.visits),
        h('td', {}, p.lastVisit ? fmt.date(p.lastVisit) : '—'),
        h('td', {}, p.hospitalizedHere ? h('span', { class: 'badge badge-info' }, 'в отделении') : null)))))
    : empty(q ? 'Никого не найдено' : 'Пациентов пока нет'));
}

// ---------- Карточка пациента ----------
async function openPatient(patientId) {
  const { patient } = await api.get(`/api/patients/${patientId}`);
  currentPatient = patient;
  hideVisitForm();

  const genderAge = `${patient.gender === 'M' ? 'муж.' : 'жен.'}, ${fmt.age(patient.birthDate)} лет`;
  render('patient-title',
    h('h2', { style: 'margin-bottom:4px' }, patient.fullName),
    h('div', { class: 'small muted' },
      `${genderAge} · ИИН ${patient.iin} · группа крови ${patient.bloodType ?? '—'}`,
      patient.bed ? ` · ${patient.bed.departmentId?.name ?? ''}, палата ${patient.bed.ward}, койка ${patient.bed.bedNo}` : ' · амбулаторно'),
    patient.allergies.length
      ? h('div', { style: 'margin-top:6px' }, patient.allergies.map((a) => h('span', { class: 'badge badge-critical', style: 'margin-right:4px' }, `аллергия: ${a}`)))
      : null);

  if (patient.bed) {
    render('card-vitals-controls', hoursSelect((hours) => { cardHours = hours; action(loadCardVitals)(); }, cardHours));
  } else {
    render('card-vitals-controls');
  }

  $('patient-card').classList.remove('hidden');
  scrollToEl($('patient-card'));
  await Promise.all([loadCardVitals(), loadCardAlerts(), loadCardRecords()]);
}

async function loadCardVitals() {
  if (!currentPatient.bed) {
    render('card-vitals', empty('Пациент не госпитализирован — датчиков нет'));
    return;
  }
  const data = await api.get(`/api/patients/${currentPatient._id}/vitals?hours=${cardHours}`);
  renderVitals($('card-vitals'), data, currentPatient.vitalNorms, 'card');
}

async function loadCardAlerts() {
  const { alerts } = await api.get(`/api/patients/${currentPatient._id}/alerts`);
  render('card-alerts', alerts.length ? alerts.slice(0, 8).map((a) => alertView(a, { showPatient: false })) : empty('Тревог не было'));
}

async function loadCardRecords() {
  const { records } = await api.get(`/api/patients/${currentPatient._id}/records`);
  render('card-records', records.length ? records.map(recordView) : empty('Записей нет'));
}

function closeCard() {
  currentPatient = null;
  hideVisitForm();
  $('patient-card').classList.add('hidden');
}

// ---------- Запись о визите ----------
function diagnosisRow() {
  return h('div', { class: 'dyn-row diagnosis' },
    h('input', { name: 'code', placeholder: 'J06.9', required: true, pattern: '[A-Za-z]\\d{2}(\\.\\d{1,2})?', title: 'Код МКБ-10, например J06.9 или I10' }),
    h('input', { name: 'title', placeholder: 'Название диагноза', required: true }),
    h('button', { type: 'button', class: 'btn btn-danger btn-sm', onclick: (e) => removeRow(e, 'diagnoses') }, '×'));
}

function prescriptionRow() {
  return h('div', { class: 'dyn-row prescription' },
    h('input', { name: 'drug', placeholder: 'Препарат', required: true }),
    h('input', { name: 'dose', placeholder: 'Доза, напр. 500 мг', required: true }),
    h('input', { name: 'perDay', type: 'number', min: 1, max: 24, placeholder: 'р/день', required: true }),
    h('input', { name: 'days', type: 'number', min: 1, max: 365, placeholder: 'дней', required: true }),
    h('button', { type: 'button', class: 'btn btn-danger btn-sm', onclick: (e) => removeRow(e, 'prescriptions') }, '×'));
}

function removeRow(event, containerId) {
  // Хотя бы один диагноз должен остаться
  if (containerId === 'diagnoses' && $('diagnoses').children.length === 1) return;
  event.currentTarget.parentElement.remove();
}

// Строки формы → массив объектов { имя поля: значение }
function collectRows(containerId) {
  return [...$(containerId).children].map((row) => Object.fromEntries(
    [...row.querySelectorAll('input')].map((input) => [input.name, input.type === 'number' ? Number(input.value) : input.value.trim()]),
  ));
}

function showVisitForm(appointment) {
  visitAppointment = appointment;
  render('visit-title', appointment
    ? `Приём ${fmt.time(appointment.startsAt)}${appointment.reason ? ` — ${appointment.reason}` : ''}`
    : 'Запись о визите без записи на приём (обход, консультация)');
  $('complaints').value = appointment?.reason ?? '';
  render('diagnoses', diagnosisRow());
  render('prescriptions');
  $('visit-form').classList.remove('hidden');
  $('complaints').focus();
}

function hideVisitForm() {
  visitAppointment = null;
  $('visit-form').classList.add('hidden');
}

async function startVisit(appointment) {
  await openPatient(appointment.patientId._id);
  showVisitForm(appointment);
}

async function saveVisit(event) {
  event.preventDefault();
  const body = {
    complaints: $('complaints').value.trim() || undefined,
    diagnoses: collectRows('diagnoses').map((d, i) => ({ ...d, code: d.code.toUpperCase(), primary: i === 0 })),
    prescriptions: collectRows('prescriptions'),
  };
  // С приёмом — сервер в одной транзакции создаст запись и закроет приём (status = done)
  if (visitAppointment) body.appointmentId = visitAppointment._id;
  else body.patientId = currentPatient._id;

  await api.post('/api/records', body);
  toast('Запись сохранена в медкарту');
  hideVisitForm();
  await Promise.all([loadCardRecords(), loadToday(), loadPatients()]);
}

// ---------- Запуск ----------
(async () => {
  const me = await initPage('doctor');
  render('doctor-info', `Кабинет врача · ${me.profile.specialty}, каб. ${me.profile.cabinet ?? '—'}`);

  $('patient-filter').addEventListener('input', renderPatients);
  $('close-card-btn').addEventListener('click', closeCard);
  $('new-visit-btn').addEventListener('click', () => showVisitForm(null));
  $('cancel-visit').addEventListener('click', hideVisitForm);
  $('add-diagnosis').addEventListener('click', () => $('diagnoses').append(diagnosisRow()));
  $('add-prescription').addEventListener('click', () => $('prescriptions').append(prescriptionRow()));
  $('visit-form').addEventListener('submit', action(saveVisit));

  // Тревоги — в реальном времени: сервер присылает сигнал, как только тревога появилась или её приняли
  // (в том числе из Telegram или другим врачом). Несколько сигналов подряд → одна перезагрузка списка
  const refreshAlerts = debounce(() => action(loadAlerts)(), 300);
  const refreshCardAlerts = debounce(() => action(loadCardAlerts)(), 300);

  // Если поток недоступен (сеть, прокси или быстрый туннель Cloudflare, который не пропускает SSE),
  // переходим на опрос раз в 5 секунд, а как только поток подключится — выключаем опрос
  let fastPoll = null;
  let live = false;
  function setFallback(on) {
    if (on && !fastPoll) fastPoll = setInterval(() => action(loadAlerts)(), 5000);
    if (!on && fastPoll) { clearInterval(fastPoll); fastPoll = null; }
    $('live-status').textContent = on ? 'обновление раз в 5 с' : '● в реальном времени';
  }

  subscribeAlerts((event) => {
    refreshAlerts();
    if (currentPatient && event.patientId === currentPatient._id) refreshCardAlerts();
    if (event.kind === 'created' && event.level === 'critical') toast('‼ Новая критическая тревога', 'error');
  }, (online) => {
    live = online;
    setFallback(!online);
  });
  // Поток может «висеть», не присылая ни события, ни ошибки (так ведёт себя буферизующий прокси) —
  // поэтому, если за 5 секунд он не подключился, тоже включаем опрос
  setTimeout(() => { if (!live) setFallback(true); }, 5000);
  // Поток подключается параллельно с загрузкой списков, а не после неё
  await Promise.all([loadAlerts(), loadToday(), loadPatients()]).catch((err) => toast(err.message, 'error'));

  // Запасной вариант, если поток недоступен: тревоги — раз в минуту; показатели карточки — раз в 30 секунд
  setInterval(() => action(loadAlerts)(), 60000);
  setInterval(() => { if (currentPatient?.bed) action(loadCardVitals)(); }, 30000);
})();
