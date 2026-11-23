// Записи на приём: создание (в транзакции), список своих записей, отмена.
const Appointment = require('./model');
const Doctor = require('../doctors/model');
const { HttpError } = require('../../middleware/errorHandler');
const { withTransaction } = require('../../config/transaction');
const { isScheduledSlot } = require('../doctors/schedule');

const MAX_DAYS_AHEAD = 60; // записываться можно не дальше чем на 2 месяца вперёд
const ACTIVE = Appointment.ACTIVE_STATUSES;

// Запись пациента к врачу.
// Защита от двойной записи на один слот работает в два слоя:
// 1) внутри транзакции проверяем, что слот есть в расписании и свободен, — это даёт
//    понятные сообщения об ошибке;
// 2) уникальный индекс { doctorId, startsAt } — гарантия на уровне БД: если два пациента
//    нажмут «Записаться» в одну миллисекунду, обе проверки могут пройти, но вторую вставку
//    MongoDB всё равно отклонит (ошибка 11000 → ответ 409).
async function createAppointment(patientId, body) {
  const startsAt = new Date(body.startsAt);
  if (!body.startsAt || Number.isNaN(startsAt.getTime())) {
    throw new HttpError(400, 'Укажите время приёма (startsAt)');
  }
  if (startsAt.getTime() <= Date.now()) throw new HttpError(400, 'Нельзя записаться на прошедшее время');
  if (startsAt.getTime() > Date.now() + MAX_DAYS_AHEAD * 24 * 60 * 60 * 1000) {
    throw new HttpError(400, `Запись открыта не дальше чем на ${MAX_DAYS_AHEAD} дней вперёд`);
  }
  if (body.reason !== undefined && typeof body.reason !== 'string') {
    throw new HttpError(400, 'Причина обращения должна быть строкой');
  }

  return withTransaction(async (session) => {
    // Все чтения и запись — с одной session, т.е. внутри одной транзакции
    const doctor = await Doctor.findById(body.doctorId).select('schedule').session(session);
    if (!doctor) throw new HttpError(404, 'Врач не найден');

    if (!isScheduledSlot(doctor.schedule, startsAt)) {
      throw new HttpError(400, 'Это время не входит в расписание врача');
    }

    const slotTaken = await Appointment.exists({ doctorId: doctor._id, startsAt, status: { $in: ACTIVE } }).session(session);
    if (slotTaken) throw new HttpError(409, 'Это время уже занято, выберите другое');

    const patientBusy = await Appointment.exists({ patientId, startsAt, status: 'booked' }).session(session);
    if (patientBusy) throw new HttpError(409, 'У вас уже есть запись на это время');

    const [appointment] = await Appointment.create(
      [{ patientId, doctorId: doctor._id, startsAt, reason: body.reason }],
      { session },
    );
    return appointment;
  });
}

// Записи пациента: сначала будущие (по возрастанию), затем прошедшие
async function listForPatient(patientId) {
  const all = await Appointment.find({ patientId })
    .sort({ startsAt: -1 }) // индекс { patientId: 1, startsAt: -1 }
    .populate('doctorId', 'fullName specialty cabinet')
    .lean();
  const now = Date.now();
  const upcoming = all.filter((a) => a.startsAt.getTime() > now && a.status === 'booked').reverse();
  const past = all.filter((a) => !(a.startsAt.getTime() > now && a.status === 'booked'));
  return { upcoming, past };
}

// Отмена своей предстоящей записи.
// Транзакция не нужна: проверка и изменение выполняются ОДНОЙ атомарной операцией —
// документ обновится, только если он всё ещё подходит под все условия фильтра
async function cancelAppointment(patientId, appointmentId) {
  const cancelled = await Appointment.findOneAndUpdate(
    { _id: appointmentId, patientId, status: 'booked', startsAt: { $gt: new Date() } },
    { $set: { status: 'cancelled' } },
    { returnDocument: 'after' }, // вернуть документ уже после изменения
  ).lean();
  if (cancelled) return cancelled;

  // Ничего не обновилось — выясняем причину, чтобы дать понятный ответ
  const own = await Appointment.exists({ _id: appointmentId, patientId });
  if (!own) throw new HttpError(404, 'Запись не найдена');
  throw new HttpError(409, 'Отменить можно только предстоящую запись');
}

module.exports = { createAppointment, listForPatient, cancelAppointment };
