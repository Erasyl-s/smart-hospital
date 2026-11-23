// Тесты профиля: редактирование своих данных и смена пароля.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const bcrypt = require('bcrypt');

const { connectDB, disconnectDB } = require('../src/config/db');
const app = require('../src/app');
const models = require('../src/models');
const { startServer, createClient, randomIin } = require('./helpers');

const { User, Patient, Doctor, Department } = models;
const RUN = `test_${Date.now().toString(36)}`;
let server;
let baseUrl;
const request = createClient(() => baseUrl);
const iin = randomIin();
let patientCookie;
let doctorCookie;
let dep;
let doctor;

before(async () => {
  await connectDB();
  await Promise.all(Object.values(models).map((M) => M.init()));
  ({ server, baseUrl } = startServer(app));

  const reg = await request('POST', '/api/auth/register', {
    body: { iin, password: 'secret123', fullName: 'Тестова Анна', birthDate: '1995-03-10', gender: 'F', phone: '+7 700 000 00 00' },
  });
  patientCookie = reg.cookie;

  dep = await Department.create({ name: `${RUN} Отделение` });
  doctor = await Doctor.create({ fullName: `${RUN} Врач`, specialty: 'тест', departmentId: dep._id, cabinet: '101' });
  await User.create({ login: `${RUN}_doc`, passwordHash: await bcrypt.hash('doctor123', 4), role: 'doctor', profileId: doctor._id, profileModel: 'Doctor' });
  doctorCookie = (await request('POST', '/api/auth/login', { body: { login: `${RUN}_doc`, password: 'doctor123' } })).cookie;
});

after(async () => {
  await Patient.deleteMany({ iin });
  await Doctor.deleteMany({ _id: doctor._id });
  await Department.deleteMany({ _id: dep._id });
  await User.deleteMany({ $or: [{ login: iin }, { login: new RegExp(`^${RUN}`) }] });
  server.close();
  await disconnectDB();
});

test('пациент меняет ФИО и контакты; ИИН, роль и нормы через запрос не меняются', async () => {
  const res = await request('PATCH', '/api/patients/me', {
    cookie: patientCookie,
    body: {
      fullName: '  Тестова-Иванова Анна  ', phone: '+7 701 111 22 33', email: 'anna@example.com', address: 'г. Астана',
      iin: '999999999999', role: 'admin', vitalNorms: { spo2Min: 50 }, // попытка подменить запрещённые поля
    },
  });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.equal(res.body.patient.fullName, 'Тестова-Иванова Анна', 'пробелы по краям убраны');
  assert.equal(res.body.patient.contacts.phone, '+7 701 111 22 33');

  const saved = await Patient.findOne({ iin }).lean();
  assert.equal(saved.iin, iin, 'ИИН не изменился');
  assert.equal(saved.vitalNorms.spo2Min, 95, 'нормы не изменились');
  assert.equal(saved.contacts.email, 'anna@example.com');
  assert.equal((await User.findOne({ login: iin })).role, 'patient', 'роль не изменилась');

  const me = await request('GET', '/api/auth/me', { cookie: patientCookie });
  assert.equal(me.body.user.profile.fullName, 'Тестова-Иванова Анна');
});

test('профиль пациента: пустое ФИО, плохой email и пустой запрос — 400', async () => {
  for (const body of [{ fullName: ' ' }, { email: 'не-почта' }, {}, { phone: 123 }]) {
    const res = await request('PATCH', '/api/patients/me', { cookie: patientCookie, body });
    assert.equal(res.status, 400, JSON.stringify(body));
  }
});

test('врач меняет своё ФИО; пациент не может вызвать маршрут врача и наоборот', async () => {
  const res = await request('PATCH', '/api/doctors/me', { cookie: doctorCookie, body: { fullName: `${RUN} Врач Новый`, specialty: 'хакер' } });
  assert.equal(res.status, 200);
  assert.equal(res.body.doctor.fullName, `${RUN} Врач Новый`);
  assert.equal(res.body.doctor.specialty, 'тест', 'специальность меняет только админ');

  assert.equal((await request('PATCH', '/api/doctors/me', { cookie: patientCookie, body: { fullName: 'X Y' } })).status, 403);
  assert.equal((await request('PATCH', '/api/patients/me', { cookie: doctorCookie, body: { fullName: 'X Y' } })).status, 403);
  assert.equal((await request('PATCH', '/api/patients/me', { body: { fullName: 'X Y' } })).status, 401);
});

test('смена пароля: неверный текущий — 400; после смены старый не подходит, новый — да', async () => {
  const wrong = await request('PATCH', '/api/auth/password', { cookie: patientCookie, body: { currentPassword: 'nope1234', newPassword: 'newpass123' } });
  assert.equal(wrong.status, 400);
  assert.match(wrong.body.error, /неверно/);

  const short = await request('PATCH', '/api/auth/password', { cookie: patientCookie, body: { currentPassword: 'secret123', newPassword: '123' } });
  assert.equal(short.status, 400);

  const ok = await request('PATCH', '/api/auth/password', { cookie: patientCookie, body: { currentPassword: 'secret123', newPassword: 'newpass123' } });
  assert.equal(ok.status, 200);

  assert.equal((await request('POST', '/api/auth/login', { body: { login: iin, password: 'secret123' } })).status, 401);
  assert.equal((await request('POST', '/api/auth/login', { body: { login: iin, password: 'newpass123' } })).status, 200);
  assert.equal((await request('PATCH', '/api/auth/password', { body: { currentPassword: 'a', newPassword: 'b' } })).status, 401, 'без входа нельзя');
});
