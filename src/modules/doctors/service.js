// Врачи: список, свободные слоты, рабочий день врача и его пациенты.
const bcrypt = require('bcrypt');
const Doctor = require('./model');
const Appointment = require('../appointments/model');
const Patient = require('../patients/model');
const Department = require('../departments/model');
const User = require('../auth/model');
const auth = require('../auth/service');
const { HttpError } = require('../../middleware/errorHandler');
const { withTransaction } = require('../../config/transaction');
const { parseLocalDate, slotsForDay } = require('./schedule');

const ACTIVE = Appointment.ACTIVE_STATUSES; // статусы, при которых слот занят

// Список специальностей для первого шага записи (distinct использует индекс по specialty)
async function listSpecialties() {
  const specialties = await Doctor.distinct('specialty');
  return specialties.sort((a, b) => a.localeCompare(b, 'ru'));
}

async function listDoctors({ specialty } = {}) {
  const filter = {};
  if (specialty !== undefined) {
    if (typeof specialty !== 'string') throw new HttpError(400, 'Специальность должна быть строкой');
    filter.specialty = specialty;
  }
  return Doctor.find(filter)
    .select('fullName specialty cabinet departmentId schedule')
    .populate('departmentId', 'name')
    .sort({ fullName: 1 })
    .lean();
}

// Свободные слоты врача на дату: все слоты по расписанию минус занятые и уже прошедшие
async function getFreeSlots(doctorId, dateStr) {
  const day = parseLocalDate(dateStr);
  if (!day) throw new HttpError(400, 'Дата должна быть в формате ГГГГ-ММ-ДД');

  const doctor = await Doctor.findById(doctorId).select('schedule').lean();
  if (!doctor) throw new HttpError(404, 'Врач не найден');

  const nextDay = new Date(day.getFullYear(), day.getMonth(), day.getDate() + 1);
  // Запрос по индексу { doctorId, startsAt }: только время занятых слотов за этот день
  const taken = await Appointment.find({
    doctorId,
    startsAt: { $gte: day, $lt: nextDay },
    status: { $in: ACTIVE },
  }).select('startsAt -_id').lean();
  const takenSet = new Set(taken.map((a) => a.startsAt.getTime()));

  const now = Date.now();
  return slotsForDay(doctor.schedule, day)
    .filter((slot) => slot.getTime() > now && !takenSet.has(slot.getTime()));
}

// Записи врача на сегодня (кроме отменённых) — главный экран врача
async function getTodayAppointments(doctorId) {
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const tomorrow = new Date(today.getFullYear(), today.getMonth(), today.getDate() + 1);
  return Appointment.find({
    doctorId,
    startsAt: { $gte: today, $lt: tomorrow },
    status: { $ne: 'cancelled' },
  })
    .sort({ startsAt: 1 })
    .populate('patientId', 'fullName birthDate gender allergies')
    .lean();
}

// «Мои пациенты»: все, кто записывался к врачу, плюс госпитализированные в его отделении
async function getMyPatients(doctorId) {
  const doctor = await Doctor.findById(doctorId).select('departmentId').lean();
  if (!doctor) throw new HttpError(404, 'Профиль врача не найден');

  // Агрегация: по каждому пациенту — число приёмов у этого врача и дата последнего
  const visits = await Appointment.aggregate([
    { $match: { doctorId: doctor._id, status: { $ne: 'cancelled' } } },
    { $group: { _id: '$patientId', visits: { $sum: 1 }, lastVisit: { $max: '$startsAt' } } },
  ]);
  const visitsById = new Map(visits.map((v) => [String(v._id), v]));

  const patients = await Patient.find({
    $or: [{ _id: { $in: visits.map((v) => v._id) } }, { 'bed.departmentId': doctor.departmentId }],
  })
    .select('fullName birthDate gender bed')
    .sort({ fullName: 1 })
    .lean();

  return patients.map((p) => ({
    ...p,
    visits: visitsById.get(String(p._id))?.visits ?? 0,
    lastVisit: visitsById.get(String(p._id))?.lastVisit ?? null,
    hospitalizedHere: Boolean(p.bed && String(p.bed.departmentId) === String(doctor.departmentId)),
  }));
}

// Админ добавляет врача: профиль (doctors) и учётная запись (users) — В ОДНОЙ ТРАНЗАКЦИИ,
// как и при регистрации пациента. Если логин занят, профиль врача не останется в базе.
// Расписание по умолчанию — будни, утренняя или дневная смена, слоты по 20 минут.
const SHIFTS = { morning: ['09:00', '13:00'], afternoon: ['14:00', '18:00'] };

async function createDoctor(body) {
  const login = auth.requireString(body.login, 'логин').toLowerCase();
  const password = auth.requireString(body.password, 'пароль');
  auth.checkPassword(password);
  const [from, to] = SHIFTS[body.shift ?? 'morning'] ?? [];
  if (!from) throw new HttpError(400, 'Смена: morning или afternoon');

  const department = await Department.exists({ _id: body.departmentId });
  if (!department) throw new HttpError(400, 'Отделение не найдено');

  const passwordHash = await bcrypt.hash(password, auth.BCRYPT_ROUNDS);
  return withTransaction(async (session) => {
    const [doctor] = await Doctor.create([{
      fullName: body.fullName,
      specialty: body.specialty,
      departmentId: body.departmentId,
      cabinet: body.cabinet,
      schedule: [1, 2, 3, 4, 5].map((weekday) => ({ weekday, from, to, slotMinutes: 20 })),
    }], { session });
    await User.create([{ login, passwordHash, role: 'doctor', profileId: doctor._id, profileModel: 'Doctor' }], { session });
    return doctor;
  });
}

// Врач меняет своё ФИО. Отделение, специальность, кабинет и расписание — зона администратора
async function updateOwnProfile(doctorId, body) {
  if (typeof body.fullName !== 'string' || body.fullName.trim().length < 2) {
    throw new HttpError(400, 'ФИО не может быть пустым');
  }
  if (body.fullName.trim().length > 150) throw new HttpError(400, 'ФИО — не длиннее 150 символов');
  const doctor = await Doctor.findByIdAndUpdate(
    doctorId,
    { $set: { fullName: body.fullName.trim() } },
    { returnDocument: 'after', runValidators: true },
  ).lean();
  if (!doctor) throw new HttpError(404, 'Профиль врача не найден');
  return doctor;
}

module.exports = { updateOwnProfile, listSpecialties, listDoctors, getFreeSlots, getTodayAppointments, getMyPatients, createDoctor };
