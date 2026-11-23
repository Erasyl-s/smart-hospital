// Реестр всех моделей: один require регистрирует все коллекции в Mongoose.
// Используется в server.js и в скриптах (init-db, seed, simulator).
module.exports = {
  User: require('./modules/auth/model'),
  Patient: require('./modules/patients/model'),
  Doctor: require('./modules/doctors/model'),
  Department: require('./modules/departments/model'),
  Appointment: require('./modules/appointments/model'),
  MedicalRecord: require('./modules/records/model'),
  Vital: require('./modules/vitals/model'),
  Alert: require('./modules/alerts/model'),
  TelegramLinkCode: require('./modules/telegram/model'),
};
