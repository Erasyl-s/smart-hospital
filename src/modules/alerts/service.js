// Тревоги: проверка показаний по индивидуальной норме пациента, защита от повторов,
// список активных тревог и принятие тревоги врачом.
const Alert = require('./model');
const Patient = require('../patients/model');
const Doctor = require('../doctors/model');
const { HttpError } = require('../../middleware/errorHandler');
const { assertCanViewPatient } = require('../patients/service');
const telegram = require('../telegram/notify');

const DEDUP_MINUTES = 10; // окно, в котором повторная тревога того же типа не создаётся

// Округление до десятых: 38.2 - 37.2 в JavaScript даёт 1.0000000000000036,
// без округления температура ровно на 1 °C выше нормы ошибочно считалась бы critical
const round1 = (x) => Math.round(x * 10) / 10;

// Сравнивает одно показание с нормами пациента и возвращает список нарушений.
// Чистая функция: не обращается к БД, поэтому её легко проверить тестами.
// Правило проекта:
//   вне нормы — warning;
//   critical — пульс дальше 10% от границы, температура дальше 1 °C от границы, SpO2 < 90.
// Значение ровно на границе нормы считается нормой.
function evaluateReading(norms, reading) {
  const violations = [];
  const { pulse, temp, spo2 } = reading;

  if (typeof pulse === 'number') {
    const [low, high] = norms.pulse;
    if (pulse > high) violations.push({ type: 'pulse_high', value: pulse, level: pulse > high * 1.1 ? 'critical' : 'warning' });
    else if (pulse < low) violations.push({ type: 'pulse_low', value: pulse, level: pulse < low * 0.9 ? 'critical' : 'warning' });
  }

  if (typeof temp === 'number') {
    const [low, high] = norms.temp;
    if (temp > high) violations.push({ type: 'temp_high', value: temp, level: round1(temp - high) > 1 ? 'critical' : 'warning' });
    else if (temp < low) violations.push({ type: 'temp_low', value: temp, level: round1(low - temp) > 1 ? 'critical' : 'warning' });
  }

  if (typeof spo2 === 'number' && spo2 < norms.spo2Min) {
    violations.push({ type: 'spo2_low', value: spo2, level: spo2 < 90 ? 'critical' : 'warning' });
  }

  return violations;
}

// Проверяет показание и создаёт тревоги. Повтор не создаётся, если у пациента уже есть
// НЕПРИНЯТАЯ тревога того же типа младше 10 минут — иначе при пульсе 120 каждые 5 секунд
// врач получил бы 120 одинаковых тревог за 10 минут.
// Исключение — эскалация: если висит только warning, а новое значение critical,
// создаём critical-тревогу, чтобы врач не пропустил ухудшение состояния.
// Запрос «есть ли такая тревога» идёт по индексу { patientId, type, acknowledgedAt, createdAt }.
async function checkReading(patient, reading) {
  const violations = evaluateReading(patient.vitalNorms, reading);
  const created = [];
  const at = reading.ts ?? new Date();
  const windowStart = new Date(at.getTime() - DEDUP_MINUTES * 60 * 1000);

  for (const v of violations) {
    const recent = { patientId: patient._id, type: v.type, acknowledgedAt: null, createdAt: { $gte: windowStart } };
    // Новый warning блокируется любой свежей тревогой, новый critical — только свежей critical
    const blocking = v.level === 'critical' ? { ...recent, level: 'critical' } : recent;
    if (await Alert.exists(blocking)) continue;
    const alert = await Alert.create({ patientId: patient._id, ...v, createdAt: at });
    created.push(alert);
    // Уведомление в Telegram — без await: показание и тревога сохраняются сразу,
    // а медленный или недоступный Telegram не задерживает ни API, ни симулятор
    telegram.notifyAlert(alert, patient).catch((err) => console.error('Telegram:', err.message));
  }
  return created;
}

// Активные (непринятые) тревоги: врачу — по пациентам, лежащим в его отделении; админу — все
async function listActive(user) {
  const filter = { acknowledgedBy: null };
  if (user.role === 'doctor') {
    const doctor = await Doctor.findById(user.profileId).select('departmentId').lean();
    const patientIds = await Patient.find({ 'bed.departmentId': doctor?.departmentId }).distinct('_id');
    filter.patientId = { $in: patientIds };
  }
  return Alert.find(filter)
    .sort({ createdAt: -1 })
    .limit(100)
    .populate('patientId', 'fullName bed')
    .lean();
}

// Тревоги одного пациента (для карточки), новые сверху
async function listForPatient(user, patientId, { limit = 50 } = {}) {
  await assertCanViewPatient(user, patientId);
  return Alert.find({ patientId })
    .sort({ createdAt: -1 })
    .limit(limit)
    .populate('acknowledgedBy', 'fullName')
    .lean();
}

// Врач принимает тревогу. Условие acknowledgedBy: null в самом фильтре делает операцию атомарной:
// если два врача нажмут «Принять» одновременно, обновится только у первого
async function acknowledge(user, alertId) {
  const alert = await Alert.findById(alertId).select('patientId').lean();
  if (!alert) throw new HttpError(404, 'Тревога не найдена');
  await assertCanViewPatient(user, alert.patientId);

  const updated = await Alert.findOneAndUpdate(
    { _id: alertId, acknowledgedBy: null },
    { $set: { acknowledgedBy: user.profileId, acknowledgedAt: new Date() } },
    { returnDocument: 'after' },
  ).lean();
  if (!updated) throw new HttpError(409, 'Тревога уже принята');
  return updated;
}

module.exports = { DEDUP_MINUTES, evaluateReading, checkReading, listActive, listForPatient, acknowledge };
