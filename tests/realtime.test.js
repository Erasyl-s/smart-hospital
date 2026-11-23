// Тесты тревог в реальном времени: Change Stream MongoDB → Server-Sent Events.
// Открываем настоящие SSE-соединения (как браузер) и проверяем, кому какие события приходят.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const bcrypt = require('bcrypt');

const { connectDB, disconnectDB } = require('../src/config/db');
const app = require('../src/app');
const models = require('../src/models');
const vitals = require('../src/modules/vitals/service');
const { startAlertStream } = require('../src/modules/alerts/stream');
const { startServer, createClient, randomIin } = require('./helpers');

const { User, Patient, Doctor, Department, Alert, Vital } = models;
const RUN = `test_${Date.now().toString(36)}`;
let server;
let baseUrl;
let stopStream;
const request = createClient(() => baseUrl);
const cookies = {};
const streams = [];
let patient;
const patientIin = randomIin();

// SSE-клиент на fetch: читает поток и складывает события в массив
async function openStream(cookie) {
  const controller = new AbortController();
  const res = await fetch(`${baseUrl}/api/alerts/stream`, { headers: cookie ? { Cookie: cookie } : {}, signal: controller.signal });
  const events = [];
  const stream = { status: res.status, events, close: () => controller.abort() };
  if (res.status !== 200) {
    await res.text();
    return stream;
  }
  streams.push(stream);
  (async () => {
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        let end;
        // События SSE разделяются пустой строкой; внутри — строки «event: …» и «data: …»
        while ((end = buffer.indexOf('\n\n')) >= 0) {
          const block = buffer.slice(0, end);
          buffer = buffer.slice(end + 2);
          const event = /^event: (.+)$/m.exec(block)?.[1];
          const data = /^data: (.+)$/m.exec(block)?.[1];
          if (event) events.push({ event, data: data ? JSON.parse(data) : null });
        }
      }
    } catch {
      // соединение закрыто тестом
    }
  })();
  return stream;
}

async function waitFor(check, ms = 5000) {
  const start = Date.now();
  while (Date.now() - start < ms) {
    if (check()) return true;
    await new Promise((r) => { setTimeout(r, 25); });
  }
  return false;
}
const alertEvents = (s, alertId) => s.events.filter((e) => e.event === 'alert' && (!alertId || e.data.alertId === alertId));

async function makeUser(key, role, profile) {
  await User.create({
    login: `${RUN}_${key}`, passwordHash: await bcrypt.hash('secret123', 4), role,
    profileId: profile?._id ?? null, profileModel: profile ? 'Doctor' : null,
  });
  cookies[key] = (await request('POST', '/api/auth/login', { body: { login: `${RUN}_${key}`, password: 'secret123' } })).cookie;
}

before(async () => {
  await connectDB();
  await Promise.all(Object.values(models).map((M) => M.init()));
  ({ server, baseUrl } = startServer(app));
  stopStream = startAlertStream();

  const depA = await Department.create({ name: `${RUN} Кардиология`, wards: [{ number: 1, beds: [{ no: 1, occupied: true }] }] });
  const depB = await Department.create({ name: `${RUN} Хирургия` });
  await makeUser('docA', 'doctor', await Doctor.create({ fullName: `${RUN} Врач A`, specialty: 'тест', departmentId: depA._id }));
  await makeUser('docB', 'doctor', await Doctor.create({ fullName: `${RUN} Врач B`, specialty: 'тест', departmentId: depB._id }));
  await makeUser('admin', 'admin');
  patient = await Patient.create({
    fullName: `${RUN} Пациент`, iin: randomIin(), birthDate: new Date('1970-01-01'), gender: 'M',
    bed: { departmentId: depA._id, ward: 1, bedNo: 1 }, vitalNorms: { pulse: [60, 90], temp: [36, 37.2], spo2Min: 95 },
  });
});

after(async () => {
  streams.forEach((s) => s.close());
  await stopStream();
  await Alert.deleteMany({ patientId: patient._id });
  await Vital.deleteMany({ 'meta.patientId': patient._id });
  await Patient.deleteMany({ $or: [{ _id: patient._id }, { iin: patientIin }] });
  await Doctor.deleteMany({ fullName: new RegExp(`^${RUN}`) });
  await Department.deleteMany({ name: new RegExp(`^${RUN}`) });
  await User.deleteMany({ $or: [{ login: new RegExp(`^${RUN}`) }, { login: patientIin }] });
  server.close();
  await disconnectDB();
});

test('поток доступен только врачам и админу', async () => {
  assert.equal((await openStream()).status, 401);
  const reg = await request('POST', '/api/auth/register', {
    body: { iin: patientIin, password: 'secret123', fullName: `${RUN} Пациент2`, birthDate: '1990-01-01', gender: 'F' },
  });
  assert.equal((await openStream(reg.cookie)).status, 403);
});

test('новая тревога приходит сразу: врачу отделения и админу, врачу другого отделения — нет', async () => {
  const [a, b, admin] = await Promise.all([openStream(cookies.docA), openStream(cookies.docB), openStream(cookies.admin)]);
  assert.ok(await waitFor(() => [a, b, admin].every((s) => s.events.some((e) => e.event === 'ready'))), 'потоки подключились');

  // Change Stream стартует асинхронно — ждём, пока он начнёт доставлять события (пробные тревоги)
  assert.ok(await waitFor(() => {
    Alert.create({ patientId: patient._id, type: 'temp_low', value: 34, level: 'warning' }).catch(() => {});
    return alertEvents(admin).length > 0;
  }, 8000), 'Change Stream заработал');
  await new Promise((r) => { setTimeout(r, 300); });
  [a, b, admin].forEach((s) => { s.events.length = 0; });

  // Тревога создаётся через сервис показаний — как в симуляторе, БЕЗ HTTP-маршрута тревог:
  // сигнал на страницу доходит именно через Change Stream от самой базы
  const started = Date.now();
  const { alerts } = await vitals.addReading({ patient, pulse: 140 });
  const alertId = String(alerts[0]._id);

  assert.ok(await waitFor(() => alertEvents(a, alertId).length > 0), 'врач отделения получил событие');
  console.log(`    событие дошло за ${Date.now() - started} мс`);
  const event = alertEvents(a, alertId)[0].data;
  assert.equal(event.kind, 'created');
  assert.equal(event.level, 'critical');
  assert.deepEqual(Object.keys(event).sort(), ['alertId', 'departmentId', 'kind', 'level', 'patientId'], 'в потоке нет медданных — только сигнал');

  assert.ok(await waitFor(() => alertEvents(admin, alertId).length > 0), 'админ получил событие');
  await new Promise((r) => { setTimeout(r, 300); });
  assert.equal(alertEvents(b, alertId).length, 0, 'врач другого отделения событие не получил');

  // Принятие тревоги — тоже событие (так тревога пропадает у всех врачей отделения сразу)
  const ack = await request('PATCH', `/api/alerts/${alertId}/acknowledge`, { cookie: cookies.docA });
  assert.equal(ack.status, 200);
  assert.ok(await waitFor(() => alertEvents(a, alertId).some((e) => e.data.kind === 'acknowledged')), 'событие «принята»');
});
