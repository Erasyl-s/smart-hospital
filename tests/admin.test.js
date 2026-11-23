// Тесты маршрутов админ-панели: отделения с койками, пользователи, добавление врача,
// блокировка и удаление учётных записей, страницы.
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
let admin;
let dep;
let patient;

before(async () => {
  await connectDB();
  await Promise.all(Object.values(models).map((M) => M.init()));
  ({ server, baseUrl } = startServer(app));
  dep = await Department.create({ name: `${RUN} Отделение`, wards: [{ number: 7, beds: [{ no: 1, occupied: true }, { no: 2 }] }] });
  patient = await Patient.create({
    fullName: `${RUN} Лежачий`, iin: randomIin(), birthDate: new Date('1960-01-01'), gender: 'F',
    bed: { departmentId: dep._id, ward: 7, bedNo: 1 },
  });
  await User.create({ login: `${RUN}_admin`, passwordHash: await bcrypt.hash('secret123', 4), role: 'admin' });
  admin = (await request('POST', '/api/auth/login', { body: { login: `${RUN}_admin`, password: 'secret123' } })).cookie;
});

const regIin = randomIin(); // пациент, которого будем блокировать и удалять

after(async () => {
  const doctorIds = await Doctor.find({ fullName: new RegExp(`^${RUN}`) }).distinct('_id');
  await Doctor.deleteMany({ _id: { $in: doctorIds } });
  await Patient.deleteMany({ _id: patient._id });
  await Patient.deleteMany({ iin: regIin });
  await User.deleteMany({ login: regIin });
  await Department.deleteMany({ _id: dep._id });
  await User.deleteMany({ login: new RegExp(`^${RUN}`) });
  server.close();
  await disconnectDB();
});

test('отделения: на занятой койке — имя пациента, свободная — null', async () => {
  const res = await request('GET', '/api/departments', { cookie: admin });
  assert.equal(res.status, 200);
  const mine = res.body.departments.find((d) => d._id === String(dep._id));
  const [occupied, free] = mine.wards[0].beds;
  assert.equal(occupied.patient.fullName, patient.fullName);
  assert.equal(free.patient, null);
});

test('пользователи: без хешей паролей, фильтр по роли, неизвестная роль — 400', async () => {
  const res = await request('GET', '/api/auth/users?role=admin', { cookie: admin });
  assert.equal(res.status, 200);
  assert.ok(res.body.users.every((u) => u.role === 'admin' && u.passwordHash === undefined));
  assert.equal((await request('GET', '/api/auth/users?role=boss', { cookie: admin })).status, 400);
});

test('добавление врача: профиль + учётка, врач может войти; занятый логин — откат профиля', async () => {
  const body = {
    fullName: `${RUN} Новый Врач`, specialty: 'офтальмолог', departmentId: String(dep._id),
    cabinet: '305', shift: 'afternoon', login: `${RUN}_newdoc`, password: 'doctor123',
  };
  const res = await request('POST', '/api/doctors', { cookie: admin, body });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  assert.equal(res.body.doctor.schedule.length, 5);
  assert.equal(res.body.doctor.schedule[0].from, '14:00');

  const login = await request('POST', '/api/auth/login', { body: { login: body.login, password: body.password } });
  assert.equal(login.status, 200);
  assert.equal(login.body.user.role, 'doctor');

  // Тот же логин ещё раз — транзакция откатывает и профиль врача
  const dup = await request('POST', '/api/doctors', { cookie: admin, body: { ...body, fullName: `${RUN} Дубликат` } });
  assert.equal(dup.status, 409);
  assert.equal(await Doctor.countDocuments({ fullName: `${RUN} Дубликат` }), 0);

  // Врач не может создавать врачей
  assert.equal((await request('POST', '/api/doctors', { cookie: login.cookie, body })).status, 403);
});

test('страницы отдаются без .html, корень — на вход', async () => {
  for (const page of ['/login', '/patient', '/doctor', '/admin']) {
    const res = await fetch(baseUrl + page);
    assert.equal(res.status, 200, page);
    assert.match(res.headers.get('content-type'), /text\/html/);
  }
  const root = await fetch(`${baseUrl}/`, { redirect: 'manual' });
  assert.equal(root.status, 302);
  assert.equal(root.headers.get('location'), '/login');
});

test('блокировка: открытая сессия отключается сразу, вход — 403; разблокировка возвращает доступ', async () => {
  const reg = await request('POST', '/api/auth/register', {
    body: { iin: regIin, password: 'secret123', fullName: `${RUN} Блокируемый`, birthDate: '1990-01-01', gender: 'M' },
  });
  assert.equal(reg.status, 201);
  const userId = reg.body.user.id;
  assert.equal((await request('GET', '/api/auth/me', { cookie: reg.cookie })).status, 200);

  const block = await request('PATCH', `/api/auth/users/${userId}/block`, { cookie: admin, body: { blocked: true } });
  assert.equal(block.status, 200);
  assert.equal(block.body.user.blocked, true);
  assert.ok(block.body.user.blockedAt);

  const me = await request('GET', '/api/auth/me', { cookie: reg.cookie });
  assert.equal(me.status, 403, 'старый токен больше не работает');
  assert.equal(me.body.code, 'blocked');

  const login = await request('POST', '/api/auth/login', { body: { login: regIin, password: 'secret123' } });
  assert.equal(login.status, 403);
  const wrong = await request('POST', '/api/auth/login', { body: { login: regIin, password: 'wrong-pass' } });
  assert.equal(wrong.status, 401, 'с неверным паролем о блокировке не сообщаем');

  await request('PATCH', `/api/auth/users/${userId}/block`, { cookie: admin, body: { blocked: false } });
  assert.equal((await request('GET', '/api/auth/me', { cookie: reg.cookie })).status, 200);

  assert.equal((await request('PATCH', `/api/auth/users/${userId}/block`, { cookie: admin, body: { blocked: 'да' } })).status, 400);
  assert.equal((await request('PATCH', `/api/auth/users/${userId}/block`, { cookie: reg.cookie, body: { blocked: true } })).status, 403, 'не админ');
});

test('удаление: учётка удалена, медданные остаются, повторная регистрация по ИИН — 409', async () => {
  const login = await request('POST', '/api/auth/login', { body: { login: regIin, password: 'secret123' } });
  const userId = login.body.user.id;
  const profileId = login.body.user.profileId;

  const del = await request('DELETE', `/api/auth/users/${userId}`, { cookie: admin });
  assert.equal(del.status, 200);
  assert.equal((await request('DELETE', `/api/auth/users/${userId}`, { cookie: admin })).status, 404);

  assert.equal((await request('GET', '/api/auth/me', { cookie: login.cookie })).status, 401, 'сессия удалённого пользователя закрыта');
  assert.equal((await request('POST', '/api/auth/login', { body: { login: regIin, password: 'secret123' } })).status, 401);
  assert.ok(await Patient.exists({ _id: profileId }), 'профиль пациента сохранён');

  const again = await request('POST', '/api/auth/register', {
    body: { iin: regIin, password: 'secret123', fullName: 'Кто-то', birthDate: '1990-01-01', gender: 'M' },
  });
  assert.equal(again.status, 409);
  assert.match(again.body.error, /регистратуру/);
});

test('админ не может заблокировать или удалить сам себя', async () => {
  const me = await request('GET', '/api/auth/me', { cookie: admin });
  assert.equal((await request('PATCH', `/api/auth/users/${me.body.user.id}/block`, { cookie: admin, body: { blocked: true } })).status, 400);
  assert.equal((await request('DELETE', `/api/auth/users/${me.body.user.id}`, { cookie: admin })).status, 400);
});
