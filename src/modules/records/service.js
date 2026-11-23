// Медкарта: создание записи о визите (в транзакции) и просмотр записей пациента.
const MedicalRecord = require('./model');
const Appointment = require('../appointments/model');
const { HttpError } = require('../../middleware/errorHandler');
const { withTransaction } = require('../../config/transaction');
const { assertCanViewPatient } = require('../patients/service');

function checkArray(value, field) {
  if (value !== undefined && !Array.isArray(value)) throw new HttpError(400, `Поле «${field}» должно быть массивом`);
  return value ?? [];
}

// Врач создаёт запись о визите.
// Если визит привязан к записи на приём, то В ОДНОЙ ТРАНЗАКЦИИ:
//   1) создаётся запись медкарты;
//   2) статус приёма меняется на done.
// Так не бывает ситуации «запись в медкарте есть, а приём всё ещё висит как booked» или наоборот.
async function createRecord(user, body) {
  const diagnoses = checkArray(body.diagnoses, 'диагнозы');
  if (diagnoses.length === 0) throw new HttpError(400, 'Укажите хотя бы один диагноз');
  // Если основной диагноз не отмечен — считаем основным первый
  if (!diagnoses.some((d) => d && d.primary)) diagnoses[0] = { ...diagnoses[0], primary: true };
  if (body.complaints !== undefined && typeof body.complaints !== 'string') {
    throw new HttpError(400, 'Жалобы должны быть строкой');
  }

  const fields = {
    doctorId: user.profileId,
    complaints: body.complaints,
    diagnoses,
    prescriptions: checkArray(body.prescriptions, 'назначения'),
    labResults: checkArray(body.labResults, 'анализы'),
  };

  // Визит без записи на приём (например, обход госпитализированного пациента)
  if (!body.appointmentId) {
    if (!body.patientId) throw new HttpError(400, 'Укажите приём (appointmentId) или пациента (patientId)');
    await assertCanViewPatient(user, body.patientId);
    return MedicalRecord.create({ ...fields, patientId: body.patientId, visitDate: new Date() });
  }

  return withTransaction(async (session) => {
    // Приём должен быть именно к этому врачу — чужой приём закрыть нельзя
    const appointment = await Appointment.findOne({ _id: body.appointmentId, doctorId: user.profileId }).session(session);
    if (!appointment) throw new HttpError(404, 'Приём не найден среди ваших записей');
    if (appointment.status !== 'booked') throw new HttpError(409, 'Этот приём уже завершён или отменён');

    const [record] = await MedicalRecord.create(
      [{ ...fields, patientId: appointment.patientId, appointmentId: appointment._id, visitDate: appointment.startsAt }],
      { session },
    );
    appointment.status = 'done';
    await appointment.save({ session });
    return record;
  });
}

// Записи медкарты пациента, новые сверху (индекс { patientId: 1, visitDate: -1 })
async function listForPatient(user, patientId) {
  await assertCanViewPatient(user, patientId);
  return MedicalRecord.find({ patientId })
    .sort({ visitDate: -1 })
    .populate('doctorId', 'fullName specialty')
    .lean();
}

module.exports = { createRecord, listForPatient };
