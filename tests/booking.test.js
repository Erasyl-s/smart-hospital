// Тесты шага 4: врачи, запись на приём (транзакция), медкарта, права доступа.
// Создают собственные отделения, врачей и пациентов с уникальным префиксом и удаляют их в конце.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const bcrypt = require('bcrypt');

const { connectDB, disconnectDB } = require('../src/config/db');
const app = require('../src/app');
const { User, Patient, Doctor, Department, Appointment, MedicalRecord } = require('../src/models');
const { startServer, createClient, randomIin } = require('./helpers');

const RUN = `test_${Date.now().toString(36)}`;
const SPECIALTY = `${RUN}_терапевт`;
let server;
let baseUrl;
const request = createClient(() => baseUrl);

// Данные, созданные тестом (для очистки и для использования в тестах)
const ids = { departments: [], doctors: [] };
const cookies = {};
const patientIds = {};

// Расписание «круглые сутки каждый день», чтобы тесты не зависели от дня недели и времени запуска
const allDay = [0, 1, 2, 3, 4, 5, 6].map((weekday) => ({ weekday, from: '00:00', to: '23:40', slotMinutes: 20 }));

// Локальная дата через n дней в часы:минуты
function at(daysFromToday, hours, minutes = 0) {
  const d = new Date();
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + daysFromToday, hours, minutes);
}
const ymd = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

async function makeDoctor(key) {
  const dep = await Department.create({ name: `${RUN} отделение ${key}` });
  const doctor = await Doctor.create({ fullName: `${RUN} Врач ${key}`, specialty: SPECIALTY, departmentId: dep._id, schedule: allDay });
  ids.departments.push(dep._id);
  ids.doctors.push(doctor._id);
  const login = `${RUN}_${key}`;
  await User.create({ login, passwordHash: await bcrypt.hash('doctor123', 4), role: 'doctor', profileId: doctor._id, profileModel: 'Doctor' });
  const res = await request('POST', '/api/auth/login', { body: { login, password: 'doctor123' } });
  cookies[key] = res.cookie;
  return doctor;
}

async function makePatient(key) {
  const res = await request('POST', '/api/auth/register', {
    body: { password: 'secret123', fullName: `${RUN} Пациент ${key}`, iin: randomIin(), birthDate: '1990-01-01', gender: 'F' },
  });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  cookies[key] = res.cookie;
  patientIds[key] = res.body.user.profileId;
}

const book = (who, doctor, startsAt) => request('POST', '/api/appointments', {
  cookie: cookies[who], body: { doctorId: String(doctor._id), startsAt: startsAt.toISOString(), reason: 'Плановый осмотр' },
});

let doc1;
let doc2;

before(async () => {
  await connectDB();
  await Promise.all(Object.values(require('../src/models')).map((M) => M.init()));
  ({ server, baseUrl } = startServer(app));
  doc1 = await makeDoctor('doc1');
  doc2 = await makeDoctor('doc2');
  await makePatient('p1');
  await makePatient('p2');
  await makePatient('p3');
});

after(async () => {
  await Appointment.deleteMany({ doctorId: { $in: ids.doctors } });
  await MedicalRecord.deleteMany({ doctorId: { $in: ids.doctors } });
  await Patient.deleteMany({ _id: { $in: Object.values(patientIds) } });
  await Doctor.deleteMany({ _id: { $in: ids.doctors } });
  await Department.deleteMany({ _id: { $in: ids.departments } });
  // Врачи — по префиксу логина, пациенты — по профилю (их логин — ИИН)
  await User.deleteMany({ $or: [{ login: new RegExp(`^${RUN}`) }, { profileId: { $in: Object.values(patientIds) } }] });
  server.close();
  await disconnectDB();
});

test('специальности и список врачей по специальности', async () => {
  const spec = await request('GET', '/api/doctors/specialties', { cookie: cookies.p1 });
  assert.ok(spec.body.specialties.includes(SPECIALTY));

  const list = await request('GET', `/api/doctors?specialty=${encodeURIComponent(SPECIALTY)}`, { cookie: cookies.p1 });
  assert.equal(list.body.doctors.length, 2);
  assert.ok(list.body.doctors[0].departmentId.name.startsWith(RUN), 'название отделения подставлено через populate');

  assert.equal((await request('GET', '/api/doctors/specialties')).status, 401, 'гостю нельзя');
});

test('свободные слоты: по расписанию, без занятых; неверная дата — 400', async () => {
  const tomorrow = at(1, 0);
  const res = await request('GET', `/api/doctors/${doc1._id}/slots?date=${ymd(tomorrow)}`, { cookie: cookies.p1 });
  assert.equal(res.status, 200);
  assert.equal(res.body.slots.length, 71); // 00:00 … 23:20 с шагом 20 минут
  assert.equal(new Date(res.body.slots[0]).getTime(), tomorrow.getTime());

  const bad = await request('GET', `/api/doctors/${doc1._id}/slots?date=2026-02-31`, { cookie: cookies.p1 });
  assert.equal(bad.status, 400);
});

test('запись на приём: успех, слот исчезает из свободных, повторная запись — 409', async () => {
  const slot = at(1, 10);
  const res = await book('p1', doc1, slot);
  assert.equal(res.status, 201, JSON.stringify(res.body));
  assert.equal(res.body.appointment.status, 'booked');

  const slots = await request('GET', `/api/doctors/${doc1._id}/slots?date=${ymd(slot)}`, { cookie: cookies.p1 });
  assert.ok(!slots.body.slots.some((s) => new Date(s).getTime() === slot.getTime()));

  const again = await book('p2', doc1, slot);
  assert.equal(again.status, 409);

  const samePatientOtherDoctor = await book('p1', doc2, slot);
  assert.equal(samePatientOtherDoctor.status, 409);
  assert.match(samePatientOtherDoctor.body.error, /уже есть запись/);
});

test('гонка: два пациента одновременно записываются на один слот — успешна ровно одна запись', async () => {
  const slot = at(2, 11);
  const results = await Promise.all([book('p2', doc1, slot), book('p3', doc1, slot)]);
  const statuses = results.map((r) => r.status).sort();
  assert.deepEqual(statuses, [201, 409], JSON.stringify(results.map((r) => r.body)));
  assert.equal(await Appointment.countDocuments({ doctorId: doc1._id, startsAt: slot }), 1);
});

test('время вне расписания, середина слота и прошлое — 400', async () => {
  assert.equal((await book('p1', doc1, at(1, 10, 10))).status, 400, 'середина слота');
  assert.equal((await book('p1', doc1, at(1, 23, 50))).status, 400, 'после окончания приёма');
  assert.equal((await book('p1', doc1, at(-1, 10))).status, 400, 'прошлое');
  assert.equal((await book('p1', doc1, at(90, 10))).status, 400, 'слишком далеко');
});

test('врач не может записываться как пациент — 403', async () => {
  assert.equal((await book('doc1', doc2, at(1, 12))).status, 403);
});

test('отмена: своя предстоящая — 200 и слот свободен; повторно — 409; чужая — 404', async () => {
  const slot = at(3, 9);
  const { body } = await book('p1', doc1, slot);
  const id = body.appointment._id;

  assert.equal((await request('PATCH', `/api/appointments/${id}/cancel`, { cookie: cookies.p2 })).status, 404);
  const ok = await request('PATCH', `/api/appointments/${id}/cancel`, { cookie: cookies.p1 });
  assert.equal(ok.status, 200);
  assert.equal(ok.body.appointment.status, 'cancelled');
  assert.equal((await request('PATCH', `/api/appointments/${id}/cancel`, { cookie: cookies.p1 })).status, 409);

  // Частичный уникальный индекс: после отмены на этот слот может записаться другой пациент
  assert.equal((await book('p2', doc1, slot)).status, 201);

  const my = await request('GET', '/api/appointments/my', { cookie: cookies.p1 });
  assert.ok(my.body.upcoming.length >= 1);
  assert.ok(my.body.past.some((a) => a._id === id), 'отменённая запись — в истории');
});

test('медкарта: запись о визите закрывает приём в той же транзакции', async () => {
  const appt = await Appointment.create({ patientId: patientIds.p1, doctorId: doc1._id, startsAt: at(0, 0) });

  // Неверный код МКБ-10 — транзакция откатывается: ни записи, ни смены статуса
  const bad = await request('POST', '/api/records', {
    cookie: cookies.doc1, body: { appointmentId: String(appt._id), diagnoses: [{ code: 'плохой', title: 'x' }] },
  });
  assert.equal(bad.status, 400);
  assert.equal((await Appointment.findById(appt._id)).status, 'booked');
  assert.equal(await MedicalRecord.countDocuments({ appointmentId: appt._id }), 0);

  // Чужой врач не может закрыть приём
  const foreign = await request('POST', '/api/records', {
    cookie: cookies.doc2, body: { appointmentId: String(appt._id), diagnoses: [{ code: 'J06.9', title: 'ОРВИ' }] },
  });
  assert.equal(foreign.status, 404);

  const ok = await request('POST', '/api/records', {
    cookie: cookies.doc1,
    body: {
      appointmentId: String(appt._id),
      complaints: 'Кашель, температура',
      diagnoses: [{ code: 'j06.9', title: 'Острая инфекция верхних дыхательных путей' }],
      prescriptions: [{ drug: 'Парацетамол', dose: '500 мг', perDay: 3, days: 5 }],
    },
  });
  assert.equal(ok.status, 201, JSON.stringify(ok.body));
  assert.equal(ok.body.record.diagnoses[0].code, 'J06.9', 'код приводится к верхнему регистру');
  assert.equal(ok.body.record.diagnoses[0].primary, true, 'первый диагноз становится основным');
  assert.equal((await Appointment.findById(appt._id)).status, 'done');

  const again = await request('POST', '/api/records', {
    cookie: cookies.doc1, body: { appointmentId: String(appt._id), diagnoses: [{ code: 'J06.9', title: 'ОРВИ' }] },
  });
  assert.equal(again.status, 409);

  const my = await request('GET', '/api/records/my', { cookie: cookies.p1 });
  assert.equal(my.status, 200);
  assert.ok(my.body.records.some((r) => r.doctorId.fullName === doc1.fullName));
});

test('права: врач видит своего пациента, чужой врач — 403, пациент не открывает чужие карточки', async () => {
  // У p3 есть только запись к doc1 (из теста гонки или нет) — создаём явную запись к doc1
  await Appointment.create({ patientId: patientIds.p3, doctorId: doc1._id, startsAt: at(5, 8) });

  const own = await request('GET', `/api/patients/${patientIds.p3}`, { cookie: cookies.doc1 });
  assert.equal(own.status, 200);
  assert.equal((await request('GET', `/api/patients/${patientIds.p3}/records`, { cookie: cookies.doc1 })).status, 200);

  assert.equal((await request('GET', `/api/patients/${patientIds.p3}`, { cookie: cookies.doc2 })).status, 403);
  assert.equal((await request('GET', `/api/patients/${patientIds.p2}`, { cookie: cookies.p1 })).status, 403);
  assert.equal((await request('GET', '/api/patients/not-an-id', { cookie: cookies.doc1 })).status, 400);
});

test('рабочий день врача: записи на сегодня и список моих пациентов', async () => {
  const today = await request('GET', '/api/doctors/me/today', { cookie: cookies.doc1 });
  assert.equal(today.status, 200);
  assert.ok(today.body.appointments.every((a) => new Date(a.startsAt).toDateString() === new Date().toDateString()));
  assert.ok(today.body.appointments.some((a) => a.patientId.fullName.includes('Пациент p1')));

  const mine = await request('GET', '/api/doctors/me/patients', { cookie: cookies.doc1 });
  const p1 = mine.body.patients.find((p) => String(p._id) === patientIds.p1);
  assert.ok(p1 && p1.visits >= 1 && p1.lastVisit);

  assert.equal((await request('GET', '/api/doctors/me/today', { cookie: cookies.p1 })).status, 403);
});
