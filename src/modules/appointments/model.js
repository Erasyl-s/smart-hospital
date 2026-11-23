// Коллекция appointments — записи на приём.
// Пациент и врач связаны ССЫЛКАМИ: это самостоятельные сущности со своим жизненным циклом.
const { Schema, model } = require('mongoose');

const STATUSES = ['booked', 'done', 'cancelled'];
// Статусы, при которых запись занимает слот врача; отменённая запись слот освобождает
const ACTIVE_STATUSES = ['booked', 'done'];

const appointmentSchema = new Schema(
  {
    patientId: { type: Schema.Types.ObjectId, ref: 'Patient', required: true },
    doctorId: { type: Schema.Types.ObjectId, ref: 'Doctor', required: true },
    startsAt: { type: Date, required: [true, 'Время приёма обязательно'] },
    status: {
      type: String,
      enum: { values: STATUSES, message: 'Неизвестный статус: {VALUE}' },
      default: 'booked',
    },
    reason: { type: String, trim: true, maxlength: 500 },
  },
  { versionKey: false },
);

// Один врач — одна запись на конкретное время. Даже если два пациента
// нажмут «Записаться» одновременно, вторую вставку отклонит сама БД.
// Отменённая запись должна освобождать слот, поэтому индекс частичный:
// уникальность проверяется только среди активных записей (booked и done).
appointmentSchema.index(
  { doctorId: 1, startsAt: 1 },
  { unique: true, partialFilterExpression: { status: { $in: ACTIVE_STATUSES } } },
);
// «Мои записи» пациента, новые сверху
appointmentSchema.index({ patientId: 1, startsAt: -1 });

module.exports = model('Appointment', appointmentSchema, 'appointments');
module.exports.STATUSES = STATUSES;
module.exports.ACTIVE_STATUSES = ACTIVE_STATUSES;
