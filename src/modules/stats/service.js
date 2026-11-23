// Статистика для админ-панели — агрегации MongoDB (aggregation pipeline).
// Конвейер (pipeline) — это цепочка этапов: каждый этап получает документы от предыдущего,
// преобразует их и передаёт дальше. Вся обработка идёт внутри MongoDB,
// в приложение приходит уже готовый маленький результат.
const Appointment = require('../appointments/model');
const MedicalRecord = require('../records/model');
const Department = require('../departments/model');
const Alert = require('../alerts/model');
const vitals = require('../vitals/service');
const { HttpError } = require('../../middleware/errorHandler');

function parseDays(value, fallback, max) {
  if (value === undefined) return fallback;
  const days = Number(value);
  if (!Number.isInteger(days) || days < 1 || days > max) throw new HttpError(400, `Период — целое число дней от 1 до ${max}`);
  return days;
}

// Начало периода: полночь (days - 1) дней назад, т.е. «последние N дней, включая сегодня»
function periodStart(days) {
  const d = new Date();
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() - (days - 1));
}

// 1. Загрузка врачей: сколько приёмов у каждого врача за последние N дней
async function doctorLoad({ days } = {}) {
  days = parseDays(days, 7, 90);
  const from = periodStart(days);
  const to = new Date(from.getFullYear(), from.getMonth(), from.getDate() + days);

  return Appointment.aggregate([
    // $match первым этапом — отбираем только нужные записи (может использовать индекс)
    { $match: { startsAt: { $gte: from, $lt: to }, status: { $ne: 'cancelled' } } },
    // $group — одна строка на врача; $cond считает приёмы по статусу
    {
      $group: {
        _id: '$doctorId',
        total: { $sum: 1 },
        done: { $sum: { $cond: [{ $eq: ['$status', 'done'] }, 1, 0] } },
        booked: { $sum: { $cond: [{ $eq: ['$status', 'booked'] }, 1, 0] } },
      },
    },
    // $lookup — аналог JOIN: подтягиваем документ врача по ссылке doctorId
    { $lookup: { from: 'doctors', localField: '_id', foreignField: '_id', as: 'doctor' } },
    { $unwind: '$doctor' }, // массив из одного врача → поле-объект
    { $lookup: { from: 'departments', localField: 'doctor.departmentId', foreignField: '_id', as: 'department' } },
    {
      $project: {
        _id: 0,
        doctorId: '$_id',
        fullName: '$doctor.fullName',
        specialty: '$doctor.specialty',
        department: { $first: '$department.name' },
        total: 1,
        done: 1,
        booked: 1,
      },
    },
    { $sort: { total: -1, fullName: 1 } },
  ]);
}

// 2. Средние показатели пациента по часам — та же агрегация, что строит график
//    ($dateTrunc до часа + $group с $avg), см. vitals/service.js → getSeries
async function hourlyVitals(user, patientId, { hours } = {}) {
  return vitals.getSeries(user, patientId, { hours: hours ?? 24, bin: 60 });
}

// 3. Топ-10 диагнозов (по всем визитам или за последние N дней)
async function topDiagnoses({ days } = {}) {
  const match = days === undefined ? {} : { visitDate: { $gte: periodStart(parseDays(days, 30, 3650)) } };
  return MedicalRecord.aggregate([
    { $match: match },
    // $unwind разворачивает массив: визит с двумя диагнозами превращается в два документа
    { $unwind: '$diagnoses' },
    { $group: { _id: '$diagnoses.code', title: { $first: '$diagnoses.title' }, count: { $sum: 1 } } },
    { $sort: { count: -1, _id: 1 } },
    { $limit: 10 },
    { $project: { _id: 0, code: '$_id', title: 1, count: 1 } },
  ]);
}

// 4. Занятость коек по отделениям
async function bedOccupancy() {
  const departments = await Department.aggregate([
    // Двойной $unwind: отделение → палаты → койки; на выходе один документ на койку
    { $unwind: '$wards' },
    { $unwind: '$wards.beds' },
    {
      $group: {
        _id: '$_id',
        name: { $first: '$name' },
        total: { $sum: 1 },
        occupied: { $sum: { $cond: ['$wards.beds.occupied', 1, 0] } },
      },
    },
    {
      $project: {
        _id: 0,
        departmentId: '$_id',
        name: 1,
        total: 1,
        occupied: 1,
        free: { $subtract: ['$total', '$occupied'] },
        percent: { $round: [{ $multiply: [{ $divide: ['$occupied', '$total'] }, 100] }, 0] },
      },
    },
    { $sort: { name: 1 } },
  ]);

  const total = departments.reduce((s, d) => s + d.total, 0);
  const occupied = departments.reduce((s, d) => s + d.occupied, 0);
  return {
    departments,
    summary: { total, occupied, free: total - occupied, percent: total ? Math.round((occupied / total) * 100) : 0 },
  };
}

// 5. Непринятые тревоги по отделениям.
// В тревоге нет отделения — оно есть только у пациента (bed.departmentId),
// поэтому сначала $lookup к пациенту, затем группировка по его отделению
async function unacknowledgedByDepartment() {
  return Alert.aggregate([
    { $match: { acknowledgedBy: null } },
    { $lookup: { from: 'patients', localField: 'patientId', foreignField: '_id', as: 'patient' } },
    { $unwind: '$patient' },
    {
      $group: {
        _id: '$patient.bed.departmentId', // null — пациента уже выписали
        total: { $sum: 1 },
        critical: { $sum: { $cond: [{ $eq: ['$level', 'critical'] }, 1, 0] } },
        patients: { $addToSet: '$patientId' }, // уникальные пациенты
        oldest: { $min: '$createdAt' },
      },
    },
    { $lookup: { from: 'departments', localField: '_id', foreignField: '_id', as: 'department' } },
    {
      $project: {
        _id: 0,
        departmentId: '$_id',
        name: { $ifNull: [{ $first: '$department.name' }, 'Выписанные пациенты'] },
        total: 1,
        critical: 1,
        warning: { $subtract: ['$total', '$critical'] },
        patients: { $size: '$patients' },
        oldest: 1,
      },
    },
    { $sort: { critical: -1, total: -1 } },
  ]);
}

// Всё для главной страницы админки одним запросом — агрегации выполняются параллельно
async function overview() {
  const [load, diagnoses, beds, alerts] = await Promise.all([
    doctorLoad(), topDiagnoses(), bedOccupancy(), unacknowledgedByDepartment(),
  ]);
  return { doctorLoad: load, topDiagnoses: diagnoses, bedOccupancy: beds, unacknowledgedAlerts: alerts };
}

module.exports = { doctorLoad, hourlyVitals, topDiagnoses, bedOccupancy, unacknowledgedByDepartment, overview };
