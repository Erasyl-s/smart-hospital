// Коллекция medical_records — записи медкарты (одна запись = один визит к врачу).
// Диагнозы, назначения и анализы ВЛОЖЕНЫ: они относятся только к этому визиту.
const { Schema, model } = require('mongoose');

const diagnosisSchema = new Schema(
  {
    // Код МКБ-10: буква, две цифры и необязательная часть после точки, например J06.9 или I10
    code: { type: String, required: true, uppercase: true, match: [/^[A-Z]\d{2}(\.\d{1,2})?$/, 'Неверный код МКБ-10'] },
    title: { type: String, required: true, trim: true },
    primary: { type: Boolean, default: false }, // основной диагноз
  },
  { _id: false },
);

const prescriptionSchema = new Schema(
  {
    drug: { type: String, required: true, trim: true },
    dose: { type: String, required: true, trim: true }, // строка, например «500 мг»
    perDay: { type: Number, required: true, min: 1, max: 24 },
    days: { type: Number, required: true, min: 1, max: 365 },
  },
  { _id: false },
);

const labResultSchema = new Schema(
  {
    test: { type: String, required: true, trim: true },
    value: { type: Number, required: true },
    unit: { type: String, trim: true },
    normRange: { type: String, trim: true }, // например «3.9–5.5»
  },
  { _id: false },
);

const recordSchema = new Schema(
  {
    patientId: { type: Schema.Types.ObjectId, ref: 'Patient', required: true },
    doctorId: { type: Schema.Types.ObjectId, ref: 'Doctor', required: true },
    appointmentId: { type: Schema.Types.ObjectId, ref: 'Appointment', default: null },
    visitDate: { type: Date, required: true, default: Date.now },
    complaints: { type: String, trim: true },
    diagnoses: { type: [diagnosisSchema], default: [] },
    prescriptions: { type: [prescriptionSchema], default: [] },
    labResults: { type: [labResultSchema], default: [] },
  },
  { versionKey: false },
);

// Медкарта пациента, новые визиты сверху. Индекс начинается с patientId,
// поэтому он же покрывает и простой поиск по patientId из схемы проекта
recordSchema.index({ patientId: 1, visitDate: -1 });

module.exports = model('MedicalRecord', recordSchema, 'medical_records');
