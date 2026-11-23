// Коллекция doctors — профиль врача.
// Расписание ВЛОЖЕНО: оно принадлежит только этому врачу и всегда читается вместе с ним.
const { Schema, model } = require('mongoose');

const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/; // время в формате ЧЧ:ММ

// Один интервал приёма в неделю, например: понедельник 09:00–13:00, слоты по 20 минут
const scheduleItemSchema = new Schema(
  {
    // День недели как в JavaScript Date.getDay(): 0 — воскресенье, 1 — понедельник ... 6 — суббота
    weekday: {
      type: Number,
      required: true,
      min: [0, 'День недели — число от 0 до 6'],
      max: [6, 'День недели — число от 0 до 6'],
    },
    from: { type: String, required: true, match: [TIME_RE, 'Время начала в формате ЧЧ:ММ'] },
    to: { type: String, required: true, match: [TIME_RE, 'Время окончания в формате ЧЧ:ММ'] },
    slotMinutes: {
      type: Number,
      required: true,
      min: [5, 'Слот — от 5 до 120 минут'],
      max: [120, 'Слот — от 5 до 120 минут'],
      default: 20,
    },
  },
  { _id: false },
);

// Строки ЧЧ:ММ одинаковой длины можно сравнивать как строки: '09:00' < '13:00'
scheduleItemSchema.path('to').validate(function (to) {
  return this.from < to;
}, 'Время окончания должно быть позже времени начала');

const doctorSchema = new Schema(
  {
    fullName: { type: String, required: [true, 'ФИО обязательно'], trim: true },
    specialty: { type: String, required: [true, 'Специальность обязательна'], trim: true },
    departmentId: { type: Schema.Types.ObjectId, ref: 'Department', required: true },
    schedule: { type: [scheduleItemSchema], default: [] },
    cabinet: { type: String, trim: true },
  },
  { versionKey: false },
);

// Пациент выбирает сначала специальность, потом врача — поиск по specialty должен быть быстрым
doctorSchema.index({ specialty: 1 });
// Врачи отделения (для админки и агрегаций)
doctorSchema.index({ departmentId: 1 });

module.exports = model('Doctor', doctorSchema, 'doctors');
