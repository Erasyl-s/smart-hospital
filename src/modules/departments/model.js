// Коллекция departments — отделения больницы.
// Палаты и койки ВЛОЖЕНЫ: их немного (десятки), они не существуют без отделения,
// и занятость коек удобно считать одной агрегацией по одному документу.
const { Schema, model } = require('mongoose');

const bedSchema = new Schema(
  {
    no: { type: Number, required: true, min: 1 },
    occupied: { type: Boolean, default: false },
  },
  { _id: false },
);

const wardSchema = new Schema(
  {
    number: { type: Number, required: true, min: 1 },
    beds: { type: [bedSchema], default: [] },
  },
  { _id: false },
);

const departmentSchema = new Schema(
  {
    name: { type: String, required: [true, 'Название отделения обязательно'], trim: true },
    headDoctorId: { type: Schema.Types.ObjectId, ref: 'Doctor', default: null },
    wards: { type: [wardSchema], default: [] },
  },
  { versionKey: false },
);

departmentSchema.index({ name: 1 }, { unique: true });

module.exports = model('Department', departmentSchema, 'departments');
