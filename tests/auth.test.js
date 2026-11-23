// Тесты авторизации. Запуск: npm test
// Работают с базой из MONGODB_URI (.env). Создают пользователей с уникальным префиксом
// и удаляют всё созданное в конце, поэтому существующие данные не затрагиваются.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const cookieParser = require('cookie-parser');
const bcrypt = require('bcrypt');

const { connectDB, disconnectDB } = require('../src/config/db');
const app = require('../src/app');
const { User, Patient } = require('../src/models');
const { requireAuth, requireRole } = require('../src/middleware/auth');
const { errorHandler } = require('../src/middleware/errorHandler');

const { startServer, createClient, randomIin } = require('./helpers');

const RUN = `test_${Date.now().toString(36)}`; // префикс логинов сотрудников этого запуска
let server;
let baseUrl;
const request = createClient(() => baseUrl);
const iins = []; // ИИН всех пациентов теста (= их логины) — для очистки

const newIin = () => {
  const iin = randomIin();
  iins.push(iin);
  return iin;
};
const newPatient = (overrides = {}) => ({
  password: 'secret123',
  fullName: 'Тестов Тест',
  iin: newIin(),
  birthDate: '2000-05-15',
  gender: 'M',
  ...overrides,
});

before(async () => {
  await connectDB();
  await Promise.all([User.init(), Patient.init()]); // дождаться построения индексов

  // Тестовое приложение для проверки ролей: два защищённых маршрута
  const roleApp = express();
  roleApp.use(cookieParser());
  roleApp.get('/doctor-only', requireAuth, requireRole('doctor'), (req, res) => res.json({ user: req.user }));
  roleApp.get('/staff', requireAuth, requireRole('doctor', 'admin'), (req, res) => res.json({ ok: true }));
  app.use('/role-test', roleApp);
  app.use(errorHandler);

  ({ server, baseUrl } = startServer(app));
});

after(async () => {
  await Patient.deleteMany({ iin: { $in: iins } });
  await User.deleteMany({ $or: [{ login: { $in: iins } }, { login: new RegExp(`^${RUN}`) }] });
  server.close();
  await disconnectDB();
});

test('регистрация пациента: создаёт профиль и учётку, ставит httpOnly cookie', async () => {
  const data = newPatient();
  const res = await request('POST', '/api/auth/register', { body: data });
  assert.equal(res.status, 201);
  assert.equal(res.body.user.role, 'patient');
  assert.equal(res.body.user.passwordHash, undefined, 'хеш пароля не должен уходить клиенту');
  assert.match(res.setCookie, /HttpOnly/i);
  assert.match(res.setCookie, /SameSite=Lax/i);

  const patient = await Patient.findById(res.body.user.profileId);
  assert.equal(patient.iin, data.iin);
  assert.equal(res.body.user.login, data.iin, 'логин пациента — его ИИН');
  const user = await User.findOne({ login: data.iin });
  assert.notEqual(user.passwordHash, data.password, 'пароль хранится только в виде хеша');

  const again = await request('POST', '/api/auth/register', { body: { ...data, fullName: 'Другой' } });
  assert.equal(again.status, 409, 'тот же ИИН второй раз не регистрируется');
});

test('транзакция: если учётку создать не удалось, профиль пациента откатывается', async () => {
  // Логин уже занят (сотрудник с логином из 12 цифр): профиль пациента создастся
  // первым шагом транзакции, а учётка упадёт на уникальном индексе — профиль должен откатиться
  const iin = newIin();
  await User.create({ login: iin, passwordHash: await bcrypt.hash('x', 4), role: 'admin' });

  const res = await request('POST', '/api/auth/register', { body: newPatient({ iin }) });
  assert.equal(res.status, 409);
  assert.equal(await Patient.countDocuments({ iin }), 0, 'пациент должен откатиться вместе с транзакцией');
});

test('регистрация: неверные данные — 400 с понятной ошибкой', async () => {
  const shortPass = await request('POST', '/api/auth/register', { body: newPatient({ password: '123' }) });
  assert.equal(shortPass.status, 400);
  assert.match(shortPass.body.error, /не короче 8/);

  const badIin = await request('POST', '/api/auth/register', { body: newPatient({ iin: '12345' }) });
  assert.equal(badIin.status, 400);
  assert.match(badIin.body.error, /12 цифр/);
});

test('вход пациента по ИИН: верный пароль — 200, неверный и несуществующий — одинаковый 401', async () => {
  const data = newPatient();
  await request('POST', '/api/auth/register', { body: data });

  const ok = await request('POST', '/api/auth/login', { body: { login: ` ${data.iin} `, password: data.password } });
  assert.equal(ok.status, 200, 'вход по ИИН, пробелы по краям не мешают');
  assert.ok(ok.cookie.startsWith('token='));

  const wrongPass = await request('POST', '/api/auth/login', { body: { login: data.iin, password: 'wrong-pass' } });
  const noUser = await request('POST', '/api/auth/login', { body: { login: '000000000000', password: 'whatever1' } });
  assert.equal(wrongPass.status, 401);
  assert.equal(noUser.status, 401);
  assert.equal(wrongPass.body.error, noUser.body.error);
});

test('NoSQL-инъекция в логине отклоняется', async () => {
  const res = await request('POST', '/api/auth/login', { body: { login: { $ne: null }, password: 'x' } });
  assert.equal(res.status, 400);
});

test('/me: без cookie — 401, с cookie — профиль, после logout — cookie удалена', async () => {
  assert.equal((await request('GET', '/api/auth/me')).status, 401);

  const data = newPatient();
  const { cookie } = await request('POST', '/api/auth/register', { body: data });
  const me = await request('GET', '/api/auth/me', { cookie });
  assert.equal(me.status, 200);
  assert.equal(me.body.user.profile.fullName, data.fullName);
  assert.equal(me.body.user.passwordHash, undefined);

  const out = await request('POST', '/api/auth/logout', { cookie });
  assert.match(out.setCookie, /token=;/, 'cookie должна очищаться');

  const forged = await request('GET', '/api/auth/me', { cookie: `${cookie}x` });
  assert.equal(forged.status, 401, 'подделанный токен не принимается');
});

test('роли: пациенту — 403, врачу — 200, гостю — 401', async () => {
  const patient = await request('POST', '/api/auth/register', { body: newPatient() });

  const doctorLogin = `${RUN}_doc`;
  await User.create({ login: doctorLogin, passwordHash: await bcrypt.hash('doctor123', 4), role: 'doctor' });
  const doctor = await request('POST', '/api/auth/login', { body: { login: doctorLogin.toUpperCase(), password: 'doctor123' } });
  assert.equal(doctor.status, 200, 'логин сотрудника не зависит от регистра');

  assert.equal((await request('GET', '/role-test/doctor-only')).status, 401);
  assert.equal((await request('GET', '/role-test/doctor-only', { cookie: patient.cookie })).status, 403);
  const ok = await request('GET', '/role-test/doctor-only', { cookie: doctor.cookie });
  assert.equal(ok.status, 200);
  assert.equal(ok.body.user.role, 'doctor');
  assert.equal((await request('GET', '/role-test/staff', { cookie: doctor.cookie })).status, 200);
});
