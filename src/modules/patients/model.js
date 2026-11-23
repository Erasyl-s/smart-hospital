// Коллекция patients — профиль пациента.
// Контакты, аллергии, текущая койка и индивидуальные нормы ВЛОЖЕНЫ:
// они читаются вместе с пациентом и отдельно от него не существуют.
const { Schema, model } = require('mongoose');

const BLOOD_TYPES = ['O+', 'O-', 'A+', 'A-', 'B+', 'B-', 'AB+', 'AB-'];

// Проверка диапазона [min, max]: ровно два числа и min < max
const rangeValidator = {
  validator: (v) => v == null || (v.length === 2 && v[0] < v[1]),
  message: 'Диапазон должен быть вида [min, max], где min < max',
};

const patientSchema = new Schema(
  {
    fullName: { type: String, required: [true, 'ФИО обязательно'], trim: true },
    iin: {
      type: String,
      required: [true, 'ИИН обязателен'],
      match: [/^\d{12}$/, 'ИИН должен состоять ровно из 12 цифр'],
    },
    birthDate: { type: Date, required: true },
    gender: { type: String, enum: { values: ['M', 'F'], message: 'Пол: M или F' }, required: true },
    bloodType: { type: String, enum: { values: BLOOD_TYPES, message: 'Неизвестная группа крови: {VALUE}' } },
    contacts: {
      type: new Schema(
        {
          phone: { type: String, trim: true },
          email: { type: String, trim: true, lowercase: true },
          address: { type: String, trim: true },
        },
        { _id: false },
      ),
      default: {},
    },
    allergies: { type: [String], default: [] },
    // Текущая койка; null — пациент не госпитализирован
    bed: {
      type: new Schema(
        {
          departmentId: { type: Schema.Types.ObjectId, ref: 'Department', required: true },
          ward: { type: Number, required: true },
          bedNo: { type: Number, required: true },
        },
        { _id: false },
      ),
      default: null,
    },
    // Индивидуальные нормы показателей — по ним создаются тревоги
    vitalNorms: {
      type: new Schema(
        {
          pulse: { type: [Number], default: [60, 90], validate: rangeValidator },
          temp: { type: [Number], default: [36.0, 37.2], validate: rangeValidator },
          spo2Min: { type: Number, default: 95, min: 50, max: 100 },
        },
        { _id: false },
      ),
      default: () => ({}),
    },
  },
  { versionKey: false },
);

// Уникальный ИИН — один человек не может быть зарегистрирован дважды
patientSchema.index({ iin: 1 }, { unique: true });
// Текстовый индекс для поиска пациента по ФИО (оператор $text)
patientSchema.index({ fullName: 'text' }, { default_language: 'russian' });
// Одна койка — один пациент. Частичный индекс: учитываются только госпитализированные
patientSchema.index(
  { 'bed.departmentId': 1, 'bed.ward': 1, 'bed.bedNo': 1 },
  { unique: true, partialFilterExpression: { 'bed.departmentId': { $exists: true } } },
);

module.exports = model('Patient', patientSchema, 'patients');
module.exports.BLOOD_TYPES = BLOOD_TYPES;
