// Показания датчиков: добавление (с проверкой тревог) и выборка для графика.
// Этот же сервис использует симулятор датчиков — логика тревог работает одинаково.
const mongoose = require('mongoose');
const Vital = require('./model');
const Patient = require('../patients/model');
const alerts = require('../alerts/service');
const { HttpError } = require('../../middleware/errorHandler');
const { assertCanViewPatient } = require('../patients/service');

const FIELDS = ['pulse', 'temp', 'spo2', 'bpSys', 'bpDia'];

// Добавляет показание и сразу проверяет его на тревоги.
// patient можно передать готовым документом (симулятор уже загрузил пациентов) — так меньше запросов
async function addReading({ patientId, patient, deviceId, ts, ...values }) {
  patient = patient ?? (await Patient.findById(patientId).select('bed vitalNorms').lean());
  if (!patient) throw new HttpError(404, 'Пациент не найден');
  if (!patient.bed) throw new HttpError(409, 'Пациент не госпитализирован — датчики подключаются только к койке');

  const reading = { ts: ts ?? new Date() };
  for (const field of FIELDS) {
    if (values[field] === undefined) continue;
    if (typeof values[field] !== 'number') throw new HttpError(400, `Показание ${field} должно быть числом`);
    reading[field] = values[field];
  }
  if (Object.keys(reading).length === 1) throw new HttpError(400, 'Нет ни одного показания');

  const vital = await Vital.create({ ...reading, meta: { patientId: patient._id, deviceId: deviceId || 'manual' } });
  const created = await alerts.checkReading(patient, reading);
  return { vital, alerts: created };
}

// Размер интервала усреднения подбираем под период, чтобы на графике было ~50–150 точек
function pickBin(hours) {
  if (hours <= 3) return 2;
  if (hours <= 12) return 10;
  if (hours <= 24) return 15;
  return 60;
}

// Ряд для графика: средние значения по интервалам времени.
// $dateTrunc округляет время показания вниз до начала интервала (например, до часа),
// затем $group усредняет все показания внутри интервала.
// С binMinutes = 60 это агрегация «средние показатели пациента по часам».
async function getSeries(user, patientId, { hours = 24, bin } = {}) {
  if (!mongoose.isValidObjectId(patientId)) throw new HttpError(400, 'Некорректный идентификатор пациента');
  await assertCanViewPatient(user, patientId);
  hours = Number(hours);
  if (!Number.isFinite(hours) || hours < 1 || hours > 72) throw new HttpError(400, 'Период — от 1 до 72 часов');
  const binMinutes = bin === undefined ? pickBin(hours) : Number(bin);
  if (![1, 2, 5, 10, 15, 30, 60].includes(binMinutes)) throw new HttpError(400, 'Интервал: 1, 2, 5, 10, 15, 30 или 60 минут');

  const from = new Date(Date.now() - hours * 60 * 60 * 1000);
  // В aggregate Mongoose не приводит типы сам — ObjectId создаём явно
  const id = new mongoose.Types.ObjectId(String(patientId));

  const points = await Vital.aggregate([
    { $match: { 'meta.patientId': id, ts: { $gte: from } } },
    {
      $group: {
        _id: { $dateTrunc: { date: '$ts', unit: 'minute', binSize: binMinutes, timezone: process.env.TZ } },
        pulse: { $avg: '$pulse' },
        temp: { $avg: '$temp' },
        spo2: { $avg: '$spo2' },
        bpSys: { $avg: '$bpSys' },
        bpDia: { $avg: '$bpDia' },
        count: { $sum: 1 },
      },
    },
    { $sort: { _id: 1 } },
    {
      $project: {
        _id: 0,
        ts: '$_id',
        pulse: { $round: ['$pulse', 0] },
        temp: { $round: ['$temp', 1] },
        spo2: { $round: ['$spo2', 0] },
        bpSys: { $round: ['$bpSys', 0] },
        bpDia: { $round: ['$bpDia', 0] },
        count: 1,
      },
    },
  ]);

  // Последнее показание — для блока «сейчас» над графиком (индекс { meta.patientId, ts })
  const latest = await Vital.findOne({ 'meta.patientId': id }).sort({ ts: -1 }).lean();
  return { hours, binMinutes, points, latest };
}

module.exports = { addReading, getSeries };
