// Пациенты: карточка пациента и проверка, может ли пользователь видеть его данные.
const Patient = require('./model');
const Doctor = require('../doctors/model');
const Appointment = require('../appointments/model');
const { HttpError } = require('../../middleware/errorHandler');

// Медицинские данные — чувствительная информация, поэтому врач видит не всех пациентов,
// а только «своих»: тех, кто записан к нему на приём (сейчас или раньше),
// или тех, кто лежит в его отделении.
async function doctorHasAccess(doctorId, patientId) {
  const [hadAppointment, doctor, patient] = await Promise.all([
    Appointment.exists({ doctorId, patientId }),
    Doctor.findById(doctorId).select('departmentId').lean(),
    Patient.findById(patientId).select('bed').lean(),
  ]);
  if (!patient) throw new HttpError(404, 'Пациент не найден');
  if (hadAppointment) return true;
  return Boolean(doctor && patient.bed && String(patient.bed.departmentId) === String(doctor.departmentId));
}

// user — req.user. Пациент видит только себя, админ — всех, врач — своих пациентов
async function assertCanViewPatient(user, patientId) {
  if (user.role === 'admin') return;
  if (user.role === 'patient' && user.profileId === String(patientId)) return;
  if (user.role === 'doctor' && (await doctorHasAccess(user.profileId, patientId))) return;
  throw new HttpError(403, 'Нет доступа к данным этого пациента');
}

async function getPatient(user, patientId) {
  await assertCanViewPatient(user, patientId);
  const patient = await Patient.findById(patientId).populate('bed.departmentId', 'name').lean();
  if (!patient) throw new HttpError(404, 'Пациент не найден');
  return patient;
}

// Пациент редактирует свой профиль. БЕЛЫЙ СПИСОК полей: берём из тела запроса только
// ФИО и контакты. ИИН (это личность и логин), койка, нормы показателей, аллергии — не меняются,
// даже если их прислать: медицинские данные ведёт врач, госпитализацию — больница.
const EDITABLE_CONTACTS = ['phone', 'email', 'address'];

function optionalString(value, field, max) {
  if (value === undefined) return undefined;
  if (typeof value !== 'string') throw new HttpError(400, `Поле «${field}» должно быть строкой`);
  const trimmed = value.trim();
  if (trimmed.length > max) throw new HttpError(400, `Поле «${field}» — не длиннее ${max} символов`);
  return trimmed;
}

async function updateOwnProfile(patientId, body) {
  const set = {};
  const fullName = optionalString(body.fullName, 'ФИО', 150);
  if (fullName !== undefined) {
    if (fullName.length < 2) throw new HttpError(400, 'ФИО не может быть пустым');
    set.fullName = fullName;
  }
  for (const field of EDITABLE_CONTACTS) {
    const value = optionalString(body[field], field, 200);
    if (value !== undefined) set[`contacts.${field}`] = value; // точечное обновление вложенного поля
  }
  if (Object.keys(set).length === 0) throw new HttpError(400, 'Нет полей для изменения');
  if (set['contacts.email'] && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(set['contacts.email'])) {
    throw new HttpError(400, 'Некорректный email');
  }

  // $set меняет только перечисленные поля, остальной документ не трогает.
  // runValidators — чтобы правила Mongoose-схемы работали и при обновлении (по умолчанию — только при создании)
  const patient = await Patient.findByIdAndUpdate(patientId, { $set: set }, { returnDocument: 'after', runValidators: true }).lean();
  if (!patient) throw new HttpError(404, 'Профиль пациента не найден');
  return patient;
}

module.exports = { assertCanViewPatient, getPatient, updateOwnProfile };
