// Коллекция vitals — показания датчиков. Это TIME-SERIES коллекция.
// Почему не массив внутри пациента: показаний очень много (раз в несколько секунд),
// документ упёрся бы в лимит 16 МБ. Time-series хранит такие данные компактно
// (группирует по meta и времени в «корзины») и быстро агрегирует по интервалам.
const { Schema, model } = require('mongoose');

const THIRTY_DAYS = 30 * 24 * 60 * 60; // в секундах

const vitalSchema = new Schema(
  {
    ts: { type: Date, required: true, default: Date.now }, // время измерения
    // meta — неизменные данные об источнике; по ним MongoDB группирует измерения
    meta: {
      patientId: { type: Schema.Types.ObjectId, ref: 'Patient', required: true },
      deviceId: { type: String, required: true },
    },
    pulse: { type: Number, min: 0, max: 300 }, // уд/мин
    temp: { type: Number, min: 25, max: 45 }, // °C
    spo2: { type: Number, min: 0, max: 100 }, // %
    bpSys: { type: Number, min: 0, max: 300 }, // систолическое давление, мм рт. ст.
    bpDia: { type: Number, min: 0, max: 200 }, // диастолическое
  },
  {
    versionKey: false,
    // Mongoose создаст коллекцию через createCollection с этими опциями
    timeseries: { timeField: 'ts', metaField: 'meta', granularity: 'seconds' },
    // TTL: MongoDB сама удаляет показания старше 30 дней
    expireAfterSeconds: THIRTY_DAYS,
  },
);

// Вторичный индекс: «показания пациента за период» — главный запрос к этой коллекции
vitalSchema.index({ 'meta.patientId': 1, ts: -1 });

module.exports = model('Vital', vitalSchema, 'vitals');
