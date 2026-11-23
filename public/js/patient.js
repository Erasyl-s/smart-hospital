// Кабинет пациента: записи, запись к врачу, медкарта, график показателей

let me;
let selectedSlot = null;
let vitalsHours = 24;

// ---------- Мои записи ----------
async function loadAppointments() {
  const { upcoming, past } = await api.get('/api/appointments/my');

  render('upcoming', upcoming.length
    ? upcoming.map((a) => h('div', { class: 'list-item' },
      h('div', {},
        h('div', {}, h('strong', {}, fmt.weekday(a.startsAt)), `, ${fmt.time(a.startsAt)}`),
        h('div', {}, `${a.doctorId.fullName} · ${a.doctorId.specialty}`),
        h('div', { class: 'small muted' }, `Кабинет ${a.doctorId.cabinet || '—'}${a.reason ? ` · ${a.reason}` : ''}`)),
      h('button', { class: 'btn btn-danger btn-sm', onclick: action(() => cancel(a)) }, 'Отменить')))
    : empty('Предстоящих записей нет'));

  render('past', past.length
    ? h('table', {},
      h('thead', {}, h('tr', {}, h('th', {}, 'Дата'), h('th', {}, 'Врач'), h('th', {}, 'Статус'))),
      h('tbody', {}, past.slice(0, 15).map((a) => h('tr', {},
        h('td', {}, fmt.dateTime(a.startsAt)),
        h('td', {}, `${a.doctorId.fullName}, ${a.doctorId.specialty}`),
        h('td', {}, statusBadge(a.status))))))
    : empty('Пока нет'));
}

async function cancel(appointment) {
  if (!confirm(`Отменить запись на ${fmt.dateTime(appointment.startsAt)}?`)) return;
  await api.patch(`/api/appointments/${appointment._id}/cancel`);
  toast('Запись отменена');
  await Promise.all([loadAppointments(), loadSlots()]);
}

// ---------- Запись к врачу ----------
async function loadSpecialties() {
  const { specialties } = await api.get('/api/doctors/specialties');
  $('specialty').append(...specialties.map((s) => h('option', { value: s }, s[0].toUpperCase() + s.slice(1))));
}

async function onSpecialtyChange() {
  const specialty = $('specialty').value;
  const select = $('doctor');
  select.disabled = !specialty;
  render(select, h('option', { value: '' }, specialty ? '— выберите врача —' : '— сначала специальность —'));
  if (specialty) {
    const { doctors } = await api.get(`/api/doctors?specialty=${encodeURIComponent(specialty)}`);
    select.append(...doctors.map((d) => h('option', { value: d._id }, `${d.fullName} (каб. ${d.cabinet || '—'})`)));
  }
  await loadSlots();
}

async function loadSlots() {
  selectedSlot = null;
  $('book-btn').disabled = true;
  const doctorId = $('doctor').value;
  const date = $('date').value;
  if (!doctorId || !date) {
    render('slots', h('span', { class: 'muted small' }, 'Выберите врача и дату'));
    return;
  }
  const { slots } = await api.get(`/api/doctors/${doctorId}/slots?date=${date}`);
  if (!slots.length) {
    render('slots', h('span', { class: 'muted small' }, 'Нет свободного времени в этот день — выберите другую дату'));
    return;
  }
  render('slots', slots.map((slot) => h('button', {
    type: 'button',
    class: 'slot',
    onclick: (e) => {
      document.querySelectorAll('.slot').forEach((b) => b.classList.remove('selected'));
      e.currentTarget.classList.add('selected');
      selectedSlot = slot;
      $('book-btn').disabled = false;
    },
  }, fmt.time(slot))));
}

async function book(event) {
  event.preventDefault();
  if (!selectedSlot) return;
  await api.post('/api/appointments', { doctorId: $('doctor').value, startsAt: selectedSlot, reason: $('reason').value || undefined });
  toast(`Вы записаны на ${fmt.dateTime(selectedSlot)}`);
  $('reason').value = '';
  await Promise.all([loadAppointments(), loadSlots()]);
}

// ---------- Медкарта ----------
async function loadRecords() {
  const { records } = await api.get('/api/records/my');
  render('records', records.length ? records.map(recordView) : empty('Записей в медкарте пока нет'));
}

// ---------- Показатели ----------
async function loadVitals() {
  const data = await api.get(`/api/vitals/my?hours=${vitalsHours}`);
  renderVitals($('vitals'), data, me.profile.vitalNorms);
}

// ---------- Запуск ----------
(async () => {
  me = await initPage('patient');
  $('date').min = todayISO();
  $('date').value = todayISO();
  $('specialty').addEventListener('change', action(onSpecialtyChange));
  $('doctor').addEventListener('change', action(loadSlots));
  $('date').addEventListener('change', action(loadSlots));
  $('booking').addEventListener('submit', action(book));

  // График показываем только госпитализированным — у остальных нет датчиков
  if (me.profile.bed) {
    render('vitals-controls', hoursSelect((hours) => { vitalsHours = hours; action(loadVitals)(); }));
    setInterval(() => action(loadVitals)(), 30000); // обновление раз в 30 секунд
  } else {
    render('vitals', empty('Показатели с датчиков доступны во время госпитализации'));
  }

  await Promise.all([
    loadAppointments(), loadSpecialties(), loadRecords(), me.profile.bed ? loadVitals() : null,
  ]).catch((err) => toast(err.message, 'error'));
})();
