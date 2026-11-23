// Тесты шага 6: агрегации статистики.
// Агрегации считают по всей базе, поэтому тест создаёт своё отделение, врача и пациента
// и проверяет именно их строки в результате, а глобальные итоги сверяет с подсчётом в JavaScript.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const bcrypt = require('bcrypt');

const { connectDB, disconnectDB } = require('../src/config/db');
const app = require('../src/app');
const models = require('../src/models');
const { startServer, createClient, randomIin } = require('./helpers');

const { User, Patient, Doctor, Department, Appointment, MedicalRecord, Alert, Vital } = models;
const RUN = `test_${Date.now().toString(36)}`;
let server;
let baseUrl;
const request = createClient(() => baseUrl);
const cookies = {};
let dep;
let doctor;
let patient;

const at = (daysFromToday, hours) => {
  const d = new Date();
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + daysFromToday, hours);
};

async function loginAs(key, role, profile) {
  const login = `${RUN}_${key}`;
  await User.create({
    login, passwordHash: await bcrypt.hash('secret123', 4), role,
    profileId: profile?._id ?? null, profileModel: profile ? 'Doctor' : null,
  });
  cookies[key] = (await request('POST', '/api/auth/login', { body: { login, password: 'secret123' } })).cookie;
}

before(async () => {
  await connectDB();
  await Promise.all(Object.values(models).map((M) => M.init()));
  ({ server, baseUrl } = startServer(app));

  // 4 койки, 2 заняты → 50%
  dep = await Department.create({
    name: `${RUN} Отделение`,
    wards: [
      { number: 1, beds: [{ no: 1, occupied: true }, { no: 2, occupied: false }, { no: 3, occupied: true }] },
      { number: 2, beds: [{ no: 1, occupied: false }] },
    ],
  });
  doctor = await Doctor.create({ fullName: `${RUN} Врач`, specialty: 'тест', departmentId: dep._id });
  patient = await Patient.create({
    fullName: `${RUN} Пациент`, iin: randomIin(), birthDate: new Date('1970-01-01'), gender: 'M',
    bed: { departmentId: dep._id, ward: 1, bedNo: 1 },
  });

  await Appointment.insertMany([
    { patientId: patient._id, doctorId: doctor._id, startsAt: at(0, 9), status: 'done' },
    { patientId: patient._id, doctorId: doctor._id, startsAt: at(-2, 10), status: 'booked' },
    { patientId: patient._id, doctorId: doctor._id, startsAt: at(-1, 11), status: 'cancelled' }, // не считается
    { patientId: patient._id, doctorId: doctor._id, startsAt: at(-10, 12), status: 'done' }, // вне 7 дней
  ]);

  await Alert.insertMany([
    { patientId: patient._id, type: 'pulse_high', value: 130, level: 'critical' },
    { patientId: patient._id, type: 'spo2_low', value: 93, level: 'warning' },
    { patientId: patient._id, type: 'temp_high', value: 38, level: 'warning', acknowledgedBy: doctor._id, acknowledgedAt: new Date() },
  ]);

  // Показания за 2 часа: по два в час — средние по часам
  const hourStart = new Date();
  hourStart.setMinutes(0, 0, 0);
  await Vital.insertMany([-2, -1].flatMap((h) => [10, 40].map((m, i) => ({
    ts: new Date(hourStart.getTime() + h * 3600e3 + m * 60e3),
    meta: { patientId: patient._id, deviceId: 'T' },
    pulse: 70 + i * 10, // 70 и 80 → среднее 75
  }))));

  await loginAs('admin', 'admin');
  await loginAs('doc', 'doctor', doctor);
});

after(async () => {
  await Appointment.deleteMany({ doctorId: doctor._id });
  await Alert.deleteMany({ patientId: patient._id });
  await Vital.deleteMany({ 'meta.patientId': patient._id });
  await Patient.deleteMany({ _id: patient._id });
  await Doctor.deleteMany({ _id: doctor._id });
  await Department.deleteMany({ _id: dep._id });
  await User.deleteMany({ login: new RegExp(`^${RUN}`) });
  server.close();
  await disconnectDB();
});

test('доступ: только админ; врач — 403, гость — 401', async () => {
  assert.equal((await request('GET', '/api/stats/overview')).status, 401);
  assert.equal((await request('GET', '/api/stats/overview', { cookie: cookies.doc })).status, 403);
  assert.equal((await request('GET', '/api/stats/overview', { cookie: cookies.admin })).status, 200);
});

test('1. загрузка врачей: за 7 дней без отменённых; за 30 дней — больше', async () => {
  const week = await request('GET', '/api/stats/doctor-load', { cookie: cookies.admin });
  const row = week.body.doctors.find((d) => d.doctorId === String(doctor._id));
  assert.deepEqual({ total: row.total, done: row.done, booked: row.booked }, { total: 2, done: 1, booked: 1 });
  assert.equal(row.department, dep.name, '$lookup подставил отделение');
  const totals = week.body.doctors.map((d) => d.total);
  assert.deepEqual(totals, [...totals].sort((a, b) => b - a), 'отсортировано по убыванию');

  const month = await request('GET', '/api/stats/doctor-load?days=30', { cookie: cookies.admin });
  assert.equal(month.body.doctors.find((d) => d.doctorId === String(doctor._id)).total, 3);

  assert.equal((await request('GET', '/api/stats/doctor-load?days=abc', { cookie: cookies.admin })).status, 400);
});

test('2. средние показатели по часам', async () => {
  const res = await request('GET', `/api/stats/vitals-hourly/${patient._id}?hours=3`, { cookie: cookies.admin });
  assert.equal(res.status, 200);
  assert.equal(res.body.binMinutes, 60);
  assert.ok(res.body.points.length >= 2);
  for (const p of res.body.points.slice(0, 2)) {
    assert.equal(p.pulse, 75);
    assert.equal(p.count, 2);
  }
});

test('3. топ-10 диагнозов совпадает с подсчётом в JavaScript', async () => {
  const res = await request('GET', '/api/stats/top-diagnoses', { cookie: cookies.admin });
  assert.equal(res.status, 200);
  const top = res.body.diagnoses;
  assert.ok(top.length <= 10);

  // Тот же подсчёт вручную: перебираем все записи медкарты
  const counts = {};
  for (const r of await MedicalRecord.find().select('diagnoses.code').lean()) {
    for (const d of r.diagnoses) counts[d.code] = (counts[d.code] ?? 0) + 1;
  }
  const expected = Object.entries(counts).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, 10);
  assert.deepEqual(top.map((d) => [d.code, d.count]), expected);
});

test('4. занятость коек: 2 из 4 = 50%, итог совпадает с суммой по отделениям', async () => {
  const res = await request('GET', '/api/stats/bed-occupancy', { cookie: cookies.admin });
  const row = res.body.departments.find((d) => d.departmentId === String(dep._id));
  assert.deepEqual({ total: row.total, occupied: row.occupied, free: row.free, percent: row.percent }, { total: 4, occupied: 2, free: 2, percent: 50 });
  const sum = res.body.departments.reduce((s, d) => s + d.total, 0);
  assert.equal(res.body.summary.total, sum);
});

test('5. непринятые тревоги по отделениям: принятые не считаются', async () => {
  const res = await request('GET', '/api/stats/unacknowledged-alerts', { cookie: cookies.admin });
  const row = res.body.departments.find((d) => d.departmentId === String(dep._id));
  assert.deepEqual(
    { total: row.total, critical: row.critical, warning: row.warning, patients: row.patients },
    { total: 2, critical: 1, warning: 1, patients: 1 },
  );
  assert.equal(row.name, dep.name);
});

test('overview: все агрегации одним запросом', async () => {
  const res = await request('GET', '/api/stats/overview', { cookie: cookies.admin });
  assert.deepEqual(Object.keys(res.body).sort(), ['bedOccupancy', 'doctorLoad', 'topDiagnoses', 'unacknowledgedAlerts']);
});
