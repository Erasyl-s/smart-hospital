// Заполнение БД тестовыми данными.
// ВНИМАНИЕ: скрипт удаляет все коллекции проекта в базе из MONGODB_URI и создаёт их заново.
// Запуск: npm run seed
//
// Генератор случайных чисел детерминированный (с фиксированным зерном), поэтому
// при каждом запуске получаются одни и те же люди и диагнозы — удобно для демонстрации.
// Даты строятся относительно текущего момента: «последний месяц» и «ближайшая неделя».
// Время приёмов считается в часовом поясе компьютера, на котором запущен скрипт.

const bcrypt = require('bcrypt');
const { Types } = require('mongoose');
const { connectDB, disconnectDB } = require('../src/config/db');
const models = require('../src/models');
const { initCollections } = require('./init-db');
const data = require('./seed-data');
const { MINUTE, slotsForDay } = require('../src/modules/doctors/schedule');

const { User, Patient, Doctor, Department, Appointment, MedicalRecord, Vital, Alert } = models;

// ---------- Настройки ----------
const SEED = 2026;
const PATIENTS = 50;
const HOSPITALIZED = 16;
const PAST_DAYS = 30; // приёмы за последний месяц
const FUTURE_DAYS = 7; // и на ближайшую неделю
const PAST_FILL = 0.3; // доля занятых слотов в прошлом
const FUTURE_FILL = 0.25; // и в будущем
const VITALS_DAYS = 3; // история показаний
const VITALS_STEP_MIN = 5; // одно показание раз в 5 минут (симулятор потом пишет чаще)

// Демо-учётки. Пароли намеренно простые — это тестовые данные, не для продакшена.
// Логин демо-пациента — его ИИН (как у всех пациентов), он подставляется ниже
const DEMO = {
  admin: { login: 'admin', password: 'admin2026' },
  doctor: { login: 'doctor', password: 'doctor2026' },
  patient: { password: 'patient2026' },
};

// ---------- Детерминированный генератор случайных чисел ----------
// Линейный конгруэнтный генератор: следующее = (a * текущее + c) mod 2^32
function createRandom(seed) {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 2 ** 32; // число от 0 (включительно) до 1
  };
}
const random = createRandom(SEED);
const int = (min, max) => min + Math.floor(random() * (max - min + 1));
const float = (min, max, digits = 1) => Number((min + random() * (max - min)).toFixed(digits));
const pick = (arr) => arr[Math.floor(random() * arr.length)];
const chance = (p) => random() < p;
const pickWeighted = (pairs) => {
  const total = pairs.reduce((s, [, w]) => s + w, 0);
  let r = random() * total;
  for (const [value, w] of pairs) {
    if ((r -= w) < 0) return value;
  }
  return pairs[pairs.length - 1][0];
};
const newId = () => new Types.ObjectId();

// ---------- ИИН с правильной контрольной цифрой ----------
// Структура ИИН: ГГММДД + цифра века и пола + 4 цифры порядкового номера + контрольная цифра.
// Цифра века и пола: 3/4 — родившиеся в 1900-х (муж./жен.), 5/6 — в 2000-х.
// Контрольная цифра: сумма цифр с весами 1..11 по модулю 11; если вышло 10 —
// повторить с весами 3..11,1,2; если снова 10 — такой номер не выдаётся.
function iinCheckDigit(digits) {
  const weights1 = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
  const weights2 = [3, 4, 5, 6, 7, 8, 9, 10, 11, 1, 2];
  const sum = (w) => digits.reduce((s, d, i) => s + d * w[i], 0) % 11;
  let check = sum(weights1);
  if (check === 10) check = sum(weights2);
  return check === 10 ? null : check;
}

let iinSerial = 1000;
function makeIin(birthDate, gender) {
  const yy = String(birthDate.getUTCFullYear() % 100).padStart(2, '0');
  const mm = String(birthDate.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(birthDate.getUTCDate()).padStart(2, '0');
  const century = birthDate.getUTCFullYear() < 2000 ? (gender === 'M' ? 3 : 4) : gender === 'M' ? 5 : 6;
  for (;;) {
    const first11 = `${yy}${mm}${dd}${century}${String(iinSerial++).padStart(4, '0')}`;
    const check = iinCheckDigit([...first11].map(Number));
    if (check !== null) return first11 + check;
  }
}

// ---------- Люди ----------
function femaleSurname(s) {
  return /(ов|ев|ин)$/.test(s) ? `${s}а` : s; // Ахметов → Ахметова, Ким → Ким
}
function makePerson() {
  const gender = chance(0.5) ? 'M' : 'F';
  const first = pick(gender === 'M' ? data.maleNames : data.femaleNames);
  const surname = pick(data.surnames);
  return { gender, fullName: `${gender === 'M' ? surname : femaleSurname(surname)} ${first}` };
}
const phone = () => `+7 7${int(0, 7)}${int(0, 9)} ${int(100, 999)} ${int(10, 99)} ${int(10, 99)}`;

// ---------- Время ----------
// Слоты расписания считает тот же модуль, что и API записи на приём
const DAY = 24 * 60 * MINUTE;
function startOfDay(date) {
  const d = new Date(date);
  d.setHours(0, 0, 0, 0);
  return d;
}

// ======================================================================
async function seed() {
  const now = new Date();
  const today = startOfDay(now);

  // ---------- Отделения и врачи ----------
  const departments = [];
  const doctors = [];
  data.departments.forEach((cfg, depIndex) => {
    const depId = newId();
    const deptDoctors = [0, 1].map((k) => {
      const person = makePerson();
      const morning = k === 0;
      const slotMinutes = (depIndex + k) % 2 === 0 ? 20 : 30;
      const schedule = [1, 2, 3, 4, 5].map((weekday) => ({
        weekday,
        from: morning ? '09:00' : '14:00',
        to: morning ? '13:00' : '18:00',
        slotMinutes,
      }));
      if (cfg.name === 'Терапия' && k === 0) {
        schedule.push({ weekday: 6, from: '09:00', to: '12:00', slotMinutes }); // дежурный терапевт по субботам
      }
      return {
        _id: newId(),
        fullName: person.fullName,
        specialty: cfg.specialty,
        departmentId: depId,
        schedule,
        cabinet: `${cfg.floor}${String(10 + depIndex * 2 + k).padStart(2, '0')}`,
      };
    });
    doctors.push(...deptDoctors);

    const wards = Array.from({ length: cfg.wards }, (_, w) => ({
      number: cfg.floor * 100 + w + 1, // палаты 201, 202, ...
      beds: Array.from({ length: cfg.bedsPerWard }, (_, b) => ({ no: b + 1, occupied: false })),
    }));
    departments.push({ _id: depId, name: cfg.name, headDoctorId: deptDoctors[0]._id, wards });
  });

  // ---------- Пациенты ----------
  const patients = Array.from({ length: PATIENTS }, (_, i) => {
    const person = makePerson();
    // Дата рождения без времени — храним как полночь UTC, чтобы день не «съезжал» из-за часового пояса
    const birthDate = new Date(Date.UTC(int(1945, 2006), int(0, 11), int(1, 28)));
    return {
      _id: newId(),
      fullName: person.fullName,
      iin: makeIin(birthDate, person.gender),
      birthDate,
      gender: person.gender,
      bloodType: pickWeighted(data.bloodTypes),
      contacts: {
        phone: phone(),
        email: `patient${String(i + 1).padStart(2, '0')}@example.com`,
        address: `г. Астана, ул. ${pick(data.streets)}, д. ${int(1, 120)}, кв. ${int(1, 200)}`,
      },
      allergies: chance(0.25) ? [pick(data.allergens)] : [],
      bed: null,
      vitalNorms: {
        pulse: [int(55, 65), int(85, 100)],
        temp: chance(0.8) ? [36.0, 37.2] : [35.8, 37.4],
        spo2Min: 95,
      },
    };
  });

  // Госпитализируем первых HOSPITALIZED пациентов: раскладываем по отделениям по кругу
  // и кладём на первую свободную койку. Флаг occupied в отделении совпадает с bed пациента
  for (let i = 0; i < HOSPITALIZED; i++) {
    const dep = departments[i % departments.length];
    const ward = dep.wards.find((w) => w.beds.some((b) => !b.occupied));
    const bed = ward.beds.find((b) => !b.occupied);
    bed.occupied = true;
    patients[i].bed = { departmentId: dep._id, ward: ward.number, bedNo: bed.no };
    // У пульмонологических пациентов хроническая гипоксия — индивидуальная норма SpO2 ниже
    if (dep.name === 'Пульмонология') patients[i].vitalNorms.spo2Min = 92;
  }

  // Демо-пациент — первый госпитализированный (кардиология), демо-врач — заведующий кардиологией
  const demoPatient = patients[0];
  const demoDoctor = doctors.find((d) => d._id.equals(departments[0].headDoctorId));

  // ---------- Приёмы ----------
  const appointments = [];
  const busy = new Set(); // «пациент + время», чтобы пациент не был у двух врачей одновременно
  for (let d = -PAST_DAYS; d <= FUTURE_DAYS; d++) {
    const day = new Date(today.getTime() + d * DAY);
    for (const doctor of doctors) {
      const spec = data.bySpecialty[doctor.specialty];
      for (const startsAt of slotsForDay(doctor.schedule, day)) {
        const isPast = startsAt < now;
        if (!chance(isPast ? PAST_FILL : FUTURE_FILL)) continue;
        const patient = pick(patients);
        const key = `${patient._id}-${startsAt.getTime()}`;
        if (busy.has(key)) continue;
        busy.add(key);
        appointments.push({
          _id: newId(),
          patientId: patient._id,
          doctorId: doctor._id,
          startsAt,
          status: isPast ? (chance(0.85) ? 'done' : 'cancelled') : 'booked',
          reason: pick(spec.complaints),
        });
      }
    }
  }

  // Гарантируем демо-сценарий: у демо-пациента есть прошлые визиты и будущая запись к демо-врачу.
  // Переназначаем несколько записей демо-врача на демо-пациента
  const demoDocAppts = appointments.filter((a) => a.doctorId.equals(demoDoctor._id));
  const pastDone = demoDocAppts.filter((a) => a.status === 'done').slice(-3);
  const futureBooked = demoDocAppts.filter((a) => a.status === 'booked').slice(0, 1);
  for (const a of [...pastDone, ...futureBooked]) a.patientId = demoPatient._id;

  // ---------- Медкарты: запись на каждый состоявшийся приём ----------
  const doctorById = new Map(doctors.map((d) => [String(d._id), d]));
  const records = appointments
    .filter((a) => a.status === 'done')
    .map((a) => {
      const spec = data.bySpecialty[doctorById.get(String(a.doctorId)).specialty];
      const [code, title] = pick(spec.diagnoses);
      const diagnoses = [{ code, title, primary: true }];
      if (chance(0.3)) {
        const [code2, title2] = pick(spec.diagnoses);
        if (code2 !== code) diagnoses.push({ code: code2, title: title2, primary: false });
      }
      const prescriptions = Array.from({ length: int(1, 2) }, () => {
        const [drug, dose] = pick(spec.drugs);
        return { drug, dose, perDay: int(1, 3), days: pick([5, 7, 10, 14, 30]) };
      });
      const labResults = chance(0.4)
        ? Array.from({ length: int(1, 3) }, () => {
          const t = pick(data.labTests);
          return { test: t.test, value: float(t.min, t.max), unit: t.unit, normRange: t.normRange };
        })
        : [];
      return {
        patientId: a.patientId,
        doctorId: a.doctorId,
        appointmentId: a._id,
        visitDate: a.startsAt,
        complaints: a.reason,
        diagnoses,
        prescriptions,
        labResults,
      };
    });

  // ---------- Показания датчиков и тревоги ----------
  // Нормальные показания колеблются около середины индивидуальной нормы, с суточным ритмом.
  // В нескольких точках специально делаем выход за норму и создаём соответствующую тревогу.
  // Уровень тревоги выбираем по правилу проекта: чуть вне нормы — warning;
  // critical — пульс дальше 10% от границы, температура дальше 1 °C, SpO2 < 90.
  const hospitalized = patients.filter((p) => p.bed);
  const steps = (VITALS_DAYS * DAY) / (VITALS_STEP_MIN * MINUTE);
  const firstTs = now.getTime() - steps * VITALS_STEP_MIN * MINUTE;

  // Заранее выбираем аномалии: [индекс пациента, номер шага, тип, уровень]
  const anomalyKinds = ['pulse_high', 'pulse_low', 'temp_high', 'spo2_low'];
  const anomalies = new Map();
  for (let k = 0; k < 12; k++) {
    // Последние 3 тревоги — в последний час, их ещё никто не принял
    const step = k >= 9 ? steps - int(1, 11) : int(0, steps - 30);
    const type = pick(anomalyKinds);
    const level = chance(0.35) ? 'critical' : 'warning';
    anomalies.set(`${int(0, hospitalized.length - 1)}-${step}`, { type, level });
  }

  function anomalyValue(norms, type, level) {
    const [pLow, pHigh] = norms.pulse;
    const [, tHigh] = norms.temp;
    const factor = level === 'critical' ? 0.15 : 0.05; // 15% — критично, 5% — предупреждение
    switch (type) {
      case 'pulse_high': return Math.round(pHigh * (1 + factor));
      case 'pulse_low': return Math.round(pLow * (1 - factor));
      // Для температуры граница critical фиксированная: больше чем на 1 °C выше нормы
      case 'temp_high': return Number((tHigh + (level === 'critical' ? 1.4 : 0.6)).toFixed(1));
      case 'spo2_low': return level === 'critical' ? 87 : Math.max(90, norms.spo2Min - 2);
      default: throw new Error(type);
    }
  }
  const fieldOf = { pulse_high: 'pulse', pulse_low: 'pulse', temp_high: 'temp', spo2_low: 'spo2' };

  const vitals = [];
  const alerts = [];
  hospitalized.forEach((p, pi) => {
    const n = p.vitalNorms;
    const pulseMid = (n.pulse[0] + n.pulse[1]) / 2;
    const tempMid = (n.temp[0] + n.temp[1]) / 2;
    const deviceId = `MON-${String(pi + 1).padStart(3, '0')}`;
    const depDoctors = doctors.filter((d) => d.departmentId.equals(p.bed.departmentId));

    for (let s = 0; s < steps; s++) {
      const ts = new Date(firstTs + s * VITALS_STEP_MIN * MINUTE);
      // Суточный ритм: днём пульс и температура чуть выше, ночью ниже
      const rhythm = Math.sin(((ts.getHours() - 9) / 24) * 2 * Math.PI);
      const reading = {
        ts,
        meta: { patientId: p._id, deviceId },
        pulse: Math.round(pulseMid + rhythm * 6 + float(-4, 4)),
        temp: Number((tempMid + rhythm * 0.2 + float(-0.15, 0.15, 2)).toFixed(1)),
        spo2: int(n.spo2Min + 1, 99),
        bpSys: int(110, 132),
        bpDia: int(68, 85),
      };

      const anomaly = anomalies.get(`${pi}-${s}`);
      if (anomaly) {
        const value = anomalyValue(n, anomaly.type, anomaly.level);
        reading[fieldOf[anomaly.type]] = value;
        const recent = now - ts < 60 * MINUTE;
        alerts.push({
          patientId: p._id,
          type: anomaly.type,
          value,
          level: anomaly.level,
          createdAt: ts,
          // Старые тревоги уже приняты дежурным врачом отделения через 5–20 минут
          acknowledgedBy: recent ? null : pick(depDoctors)._id,
          acknowledgedAt: recent ? null : new Date(ts.getTime() + int(5, 20) * MINUTE),
        });
      }
      vitals.push(reading);
    }
  });

  // ---------- Учётные записи ----------
  const hash = (password) => bcrypt.hash(password, 10);
  const users = [
    { login: DEMO.admin.login, passwordHash: await hash(DEMO.admin.password), role: 'admin' },
    {
      login: DEMO.doctor.login, passwordHash: await hash(DEMO.doctor.password),
      role: 'doctor', profileId: demoDoctor._id, profileModel: 'Doctor',
    },
    {
      login: demoPatient.iin, passwordHash: await hash(DEMO.patient.password),
      role: 'patient', profileId: demoPatient._id, profileModel: 'Patient',
    },
  ];

  // ---------- Запись в БД ----------
  // Сначала удаляем коллекции проекта и создаём их заново с индексами и валидаторами
  for (const Model of Object.values(models)) {
    await Model.collection.drop().catch((err) => {
      if (err.codeName !== 'NamespaceNotFound') throw err;
    });
  }
  await initCollections();

  // insertMany прогоняет каждый документ через валидацию Mongoose,
  // а затем MongoDB проверяет его своим валидатором $jsonSchema
  await Department.insertMany(departments);
  await Doctor.insertMany(doctors);
  await Patient.insertMany(patients);
  await Appointment.insertMany(appointments);
  await MedicalRecord.insertMany(records);
  await Vital.insertMany(vitals);
  await Alert.insertMany(alerts);
  await User.insertMany(users);

  // ---------- Итог ----------
  const count = (status) => appointments.filter((a) => a.status === status).length;
  console.log('\nБаза заполнена:');
  console.log(`  отделений: ${departments.length}, коек: ${departments.reduce((s, d) => s + d.wards.reduce((t, w) => t + w.beds.length, 0), 0)}`);
  console.log(`  врачей: ${doctors.length}`);
  console.log(`  пациентов: ${patients.length}, из них госпитализировано: ${hospitalized.length}`);
  console.log(`  приёмов: ${appointments.length} (состоялось ${count('done')}, отменено ${count('cancelled')}, запланировано ${count('booked')})`);
  console.log(`  записей медкарты: ${records.length}`);
  console.log(`  показаний датчиков: ${vitals.length}`);
  console.log(`  тревог: ${alerts.length} (непринятых ${alerts.filter((a) => !a.acknowledgedBy).length})`);

  console.log('\nДемо-учётки:');
  console.log(`  администратор: ${DEMO.admin.login} / ${DEMO.admin.password}`);
  console.log(`  врач:          ${DEMO.doctor.login} / ${DEMO.doctor.password}  (${demoDoctor.fullName}, ${demoDoctor.specialty})`);
  console.log(`  пациент:       ${demoPatient.iin} / ${DEMO.patient.password}  (${demoPatient.fullName}, вход по ИИН)`);
}

(async () => {
  try {
    const conn = await connectDB();
    console.log(`Очищаю и заполняю базу «${conn.name}»...`);
    await seed();
  } catch (err) {
    console.error('Ошибка seed:', err.message);
    process.exitCode = 1;
  } finally {
    await disconnectDB();
  }
})();
