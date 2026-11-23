// Коллекция alerts — тревоги, когда показатель выходит за индивидуальную норму пациента.
const { Schema, model } = require('mongoose');

const ALERT_TYPES = ['pulse_high', 'pulse_low', 'temp_high', 'temp_low', 'spo2_low'];
const LEVELS = ['warning', 'critical'];

const alertSchema = new Schema(
  {
    patientId: { type: Schema.Types.ObjectId, ref: 'Patient', required: true },
    type: { type: String, required: true, enum: { values: ALERT_TYPES, message: 'Неизвестный тип тревоги: {VALUE}' } },
    value: { type: Number, required: true }, // значение показателя, вызвавшее тревогу
    level: { type: String, required: true, enum: { values: LEVELS, message: 'Неизвестный уровень: {VALUE}' } },
    createdAt: { type: Date, default: Date.now },
    // null, пока тревогу не принял врач
    acknowledgedBy: { type: Schema.Types.ObjectId, ref: 'Doctor', default: null },
    acknowledgedAt: { type: Date, default: null },
  },
  { versionKey: false },
);

// Лента свежих тревог
alertSchema.index({ createdAt: -1 });
// Проверка «нет ли уже непринятой тревоги этого типа младше 10 минут»
// и список тревог в карточке пациента — оба запроса используют этот индекс
alertSchema.index({ patientId: 1, type: 1, acknowledgedAt: 1, createdAt: -1 });

module.exports = model('Alert', alertSchema, 'alerts');
module.exports.ALERT_TYPES = ALERT_TYPES;
module.exports.LEVELS = LEVELS;
