// Тесты шага 5: логика тревог, показания, график, принятие тревог.
const { test, before, after, describe } = require('node:test');
const assert = require('node:assert/strict');
const bcrypt = require('bcrypt');

const { connectDB, disconnectDB } = require('../src/config/db');
const app = require('../src/app');
const models = require('../src/models');
const { evaluateReading, checkReading } = require('../src/modules/alerts/service');
const vitals = require('../src/modules/vitals/service');
const { startServer, createClient, randomIin } = require('./helpers');

const { User, Patient, Doctor, Department, Vital, Alert } = models;
const NORMS = { pulse: [60, 90], temp: [36.0, 37.2], spo2Min: 95 };
const RUN = `test_${Date.now().toString(36)}`;
let server;
let baseUrl;
const request = createClient(() => baseUrl);

// ---------- Чистая функция: границы warning / critical ----------
describe('evaluateReading — правило тревог', () => {
  const one = (reading) => {
    const v = evaluateReading(NORMS, reading);
    return v.length ? `${v[0].type}:${v[0].level}` : 'норма';
  };

  test('норма и значения ровно на границе — без тревог', () => {
    assert.equal(one({ pulse: 75, temp: 36.6, spo2: 98 }), 'норма');
    assert.equal(one({ pulse: 90 }), 'норма');
    assert.equal(one({ pulse: 60 }), 'норма');
    assert.equal(one({ temp: 37.2 }), 'норма');
    assert.equal(one({ spo2: 95 }), 'норма');
  });

  test('пульс: critical дальше 10% от границы', () => {
    assert.equal(one({ pulse: 95 }), 'pulse_high:warning');
    assert.equal(one({ pulse: 99 }), 'pulse_high:warning'); // 90 * 1.1 = 99 — ещё warning
    assert.equal(one({ pulse: 100 }), 'pulse_high:critical');
    assert.equal(one({ pulse: 55 }), 'pulse_low:warning');
    assert.equal(one({ pulse: 54 }), 'pulse_low:warning'); // 60 * 0.9 = 54
    assert.equal(one({ pulse: 53 }), 'pulse_low:critical');
  });

  test('температура: critical дальше 1 °C от границы', () => {
    assert.equal(one({ temp: 37.5 }), 'temp_high:warning');
    assert.equal(one({ temp: 38.2 }), 'temp_high:warning'); // ровно +1 °C (с учётом погрешности float)
    assert.equal(one({ temp: 38.3 }), 'temp_high:critical');
    assert.equal(one({ temp: 35.5 }), 'temp_low:warning');
    assert.equal(one({ temp: 34.9 }), 'temp_low:critical');
  });

  test('SpO2: ниже нормы — warning, ниже 90 — critical', () => {
    assert.equal(one({ spo2: 93 }), 'spo2_low:warning');
    assert.equal(one({ spo2: 90 }), 'spo2_low:warning');
    assert.equal(one({ spo2: 89 }), 'spo2_low:critical');
    // Индивидуальная норма: у пациента с ХОБЛ норма от 92, и 93 для него — не тревога
    assert.deepEqual(evaluateReading({ ...NORMS, spo2Min: 92 }, { spo2: 93 }), []);
  });

  test('несколько нарушений сразу — несколько тревог', () => {
    const v = evaluateReading(NORMS, { pulse: 120, temp: 39, spo2: 88 });
    assert.deepEqual(v.map((x) => x.type), ['pulse_high', 'temp_high', 'spo2_low']);
  });
});

// ---------- С базой данных ----------
const ids = { departments: [], doctors: [], patients: [] };
const cookies = {};
let patient;
let outsider; // негоспитализированный пациент

async function makeDoctor(key, departmentId) {
  const doctor = await Doctor.create({ fullName: `${RUN} Врач ${key}`, specialty: `${RUN}_спец`, departmentId });
  ids.doctors.push(doctor._id);
  const login = `${RUN}_${key}`;
  await User.create({ login, passwordHash: await bcrypt.hash('doctor123', 4), role: 'doctor', profileId: doctor._id, profileModel: 'Doctor' });
  cookies[key] = (await request('POST', '/api/auth/login', { body: { login, password: 'doctor123' } })).cookie;
  return doctor;
}

describe('показания и тревоги в БД', () => {
  before(async () => {
    await connectDB();
    await Promise.all(Object.values(models).map((M) => M.init()));
    ({ server, baseUrl } = startServer(app));

    const dep = await Department.create({ name: `${RUN} Кардиология`, wards: [{ number: 1, beds: [{ no: 1, occupied: true }] }] });
    const otherDep = await Department.create({ name: `${RUN} Хирургия` });
    ids.departments.push(dep._id, otherDep._id);
    await makeDoctor('doc', dep._id);
    await makeDoctor('other', otherDep._id);

    patient = await Patient.create({
      fullName: `${RUN} Пациент`, iin: randomIin(), birthDate: new Date('1980-01-01'), gender: 'M',
      bed: { departmentId: dep._id, ward: 1, bedNo: 1 }, vitalNorms: NORMS,
    });
    outsider = await Patient.create({ fullName: `${RUN} Амбулаторный`, iin: randomIin(), birthDate: new Date('1990-01-01'), gender: 'F' });
    ids.patients.push(patient._id, outsider._id);

    const login = `${RUN}_patient`;
    await User.create({ login, passwordHash: await bcrypt.hash('secret123', 4), role: 'patient', profileId: patient._id, profileModel: 'Patient' });
    cookies.patient = (await request('POST', '/api/auth/login', { body: { login, password: 'secret123' } })).cookie;
  });

  after(async () => {
    await Vital.deleteMany({ 'meta.patientId': { $in: ids.patients } });
    await Alert.deleteMany({ patientId: { $in: ids.patients } });
    await Patient.deleteMany({ _id: { $in: ids.patients } });
    await Doctor.deleteMany({ _id: { $in: ids.doctors } });
    await Department.deleteMany({ _id: { $in: ids.departments } });
    await User.deleteMany({ login: new RegExp(`^${RUN}`) });
    server.close();
    await disconnectDB();
  });

  test('нормальное показание сохраняется без тревог', async () => {
    const { vital, alerts } = await vitals.addReading({ patient, deviceId: 'TEST', pulse: 72, temp: 36.6, spo2: 98, bpSys: 120, bpDia: 80 });
    assert.equal(alerts.length, 0);
    assert.equal(vital.meta.deviceId, 'TEST');
    assert.equal(await Vital.countDocuments({ 'meta.patientId': patient._id }), 1);
  });

  test('повтор той же тревоги в течение 10 минут не создаётся, другой тип — создаётся', async () => {
    const first = await vitals.addReading({ patient, pulse: 130 });
    assert.equal(first.alerts.length, 1);
    assert.equal(first.alerts[0].level, 'critical');

    const repeat = await vitals.addReading({ patient, pulse: 125 });
    assert.equal(repeat.alerts.length, 0, 'тот же тип за 10 минут — без новой тревоги');

    const other = await vitals.addReading({ patient, spo2: 91 });
    assert.equal(other.alerts.length, 1);
    assert.equal(other.alerts[0].type, 'spo2_low');
  });

  test('эскалация: warning → critical создаёт новую тревогу, critical → warning — нет', async () => {
    const warn = await vitals.addReading({ patient, pulse: 55 }); // 60 * 0.9 = 54 → warning
    assert.deepEqual(warn.alerts.map((a) => a.level), ['warning']);

    const crit = await vitals.addReading({ patient, pulse: 45 });
    assert.deepEqual(crit.alerts.map((a) => a.level), ['critical'], 'ухудшение — новая critical');

    assert.equal((await vitals.addReading({ patient, pulse: 44 })).alerts.length, 0, 'повтор critical — без тревоги');
    assert.equal((await vitals.addReading({ patient, pulse: 56 })).alerts.length, 0, 'warning после critical — без тревоги');
    await Alert.deleteMany({ patientId: patient._id, type: 'pulse_low' }); // не мешать следующему тесту
  });

  test('старше 10 минут или уже принятая — новая тревога создаётся', async () => {
    const old = new Date(Date.now() - 11 * 60 * 1000);
    await Alert.create({ patientId: patient._id, type: 'temp_high', value: 38, level: 'warning', createdAt: old });
    assert.equal((await checkReading(patient, { temp: 37.8 })).length, 1, 'непринятая, но старше 10 минут');

    await Alert.create({ patientId: patient._id, type: 'pulse_low', value: 50, level: 'warning', acknowledgedBy: ids.doctors[0], acknowledgedAt: new Date() });
    assert.equal((await checkReading(patient, { pulse: 50 })).length, 1, 'свежая, но уже принятая');
  });

  test('датчик не подключить к негоспитализированному пациенту — 409', async () => {
    await assert.rejects(vitals.addReading({ patient: outsider, pulse: 70 }), { status: 409 });
  });

  test('API: врач вводит показание, видит тревогу в активных и принимает её', async () => {
    const res = await request('POST', '/api/vitals', { cookie: cookies.doc, body: { patientId: String(patient._id), temp: 39.5 } });
    assert.equal(res.status, 201, JSON.stringify(res.body));
    const created = res.body.alerts.find((a) => a.type === 'temp_high');
    assert.ok(created === undefined || created.level === 'critical');

    const active = await request('GET', '/api/alerts/active', { cookie: cookies.doc });
    assert.equal(active.status, 200);
    const alert = active.body.alerts.find((a) => a.type === 'spo2_low');
    assert.ok(alert, 'тревога пациента отделения видна');
    assert.equal(alert.patientId.fullName, patient.fullName);

    const otherActive = await request('GET', '/api/alerts/active', { cookie: cookies.other });
    assert.ok(!otherActive.body.alerts.some((a) => a._id === alert._id), 'врач другого отделения не видит');
    assert.equal((await request('PATCH', `/api/alerts/${alert._id}/acknowledge`, { cookie: cookies.other })).status, 403);

    const ack = await request('PATCH', `/api/alerts/${alert._id}/acknowledge`, { cookie: cookies.doc });
    assert.equal(ack.status, 200);
    assert.ok(ack.body.alert.acknowledgedAt);
    assert.equal((await request('PATCH', `/api/alerts/${alert._id}/acknowledge`, { cookie: cookies.doc })).status, 409);

    assert.equal((await request('POST', '/api/vitals', { cookie: cookies.patient, body: { patientId: String(patient._id), pulse: 70 } })).status, 403);
    assert.equal((await request('POST', '/api/vitals', { cookie: cookies.doc, body: { patientId: String(patient._id), pulse: 'много' } })).status, 400);
  });

  test('график: средние по интервалам через $dateTrunc', async () => {
    // Два показания в один 15-минутный интервал час назад: среднее пульса (70 + 80) / 2 = 75
    const base = new Date(Date.now() - 60 * 60 * 1000);
    base.setMinutes(Math.floor(base.getMinutes() / 15) * 15, 0, 0);
    await Vital.insertMany([
      { ts: new Date(base.getTime() + 60 * 1000), meta: { patientId: patient._id, deviceId: 'T' }, pulse: 70, temp: 36.5 },
      { ts: new Date(base.getTime() + 120 * 1000), meta: { patientId: patient._id, deviceId: 'T' }, pulse: 80, temp: 36.7 },
    ]);

    const res = await request('GET', `/api/patients/${patient._id}/vitals?hours=6&bin=15`, { cookie: cookies.doc });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal(res.body.binMinutes, 15);
    const point = res.body.points.find((p) => new Date(p.ts).getTime() === base.getTime());
    assert.ok(point, 'есть точка на начало интервала');
    assert.equal(point.pulse, 75);
    assert.equal(point.temp, 36.6);
    assert.equal(point.count, 2);
    assert.ok(res.body.latest, 'последнее показание для блока «сейчас»');

    const my = await request('GET', '/api/vitals/my?hours=24', { cookie: cookies.patient });
    assert.equal(my.status, 200);
    assert.equal(my.body.binMinutes, 15);

    assert.equal((await request('GET', `/api/patients/${patient._id}/vitals?hours=500`, { cookie: cookies.doc })).status, 400);
    assert.equal((await request('GET', `/api/patients/${patient._id}/vitals`, { cookie: cookies.other })).status, 403);

    const alertsRes = await request('GET', `/api/patients/${patient._id}/alerts`, { cookie: cookies.doc });
    assert.equal(alertsRes.status, 200);
    assert.ok(alertsRes.body.alerts.length >= 3);
  });
});
