// Валидаторы $jsonSchema на уровне самой MongoDB.
//
// Зачем, если есть Mongoose-схемы: Mongoose проверяет данные только в нашем приложении.
// Если кто-то вставит документ через mongosh, Compass или другой сервис, Mongoose не участвует.
// Валидатор $jsonSchema хранится в самой коллекции, и MongoDB отклонит неверный документ
// независимо от того, откуда он пришёл. Это «последний рубеж» целостности данных.
//
// Исключение — vitals: MongoDB не поддерживает валидаторы на time-series коллекциях
// («option not supported on a time-series collection: validator»).
// Для показаний датчиков валидацию выполняет Mongoose-схема (src/modules/vitals/model.js).
//
// Запуск: npm run db:validators  (коллекции должны существовать — сначала npm run db:init)

const mongoose = require('mongoose');

// Короткие помощники, чтобы схемы читались проще
const str = (extra = {}) => ({ bsonType: 'string', ...extra });
const num = (extra = {}) => ({ bsonType: 'number', ...extra }); // 'number' = int, long, double или decimal
const date = { bsonType: 'date' };
const oid = { bsonType: 'objectId' };
const oidOrNull = { bsonType: ['objectId', 'null'] };
const bool = { bsonType: 'bool' };
const obj = (required, properties) => ({ bsonType: 'object', required, properties });
const arrayOf = (items) => ({ bsonType: 'array', items });
const TIME = '^([01][0-9]|2[0-3]):[0-5][0-9]$';

const schemas = {
  users: obj(['login', 'passwordHash', 'role'], {
    login: str({ minLength: 3, description: 'логин, не короче 3 символов' }),
    passwordHash: str({ minLength: 20, description: 'bcrypt-хеш пароля' }),
    role: { enum: ['patient', 'doctor', 'admin'], description: 'роль пользователя' },
    profileId: oidOrNull,
    profileModel: { enum: ['Patient', 'Doctor', null] },
    blocked: bool,
    blockedAt: { bsonType: ['date', 'null'] },
    telegramChatId: num({ description: 'id чата с Telegram-ботом' }),
    telegramLinkedAt: date,
    createdAt: date,
  }),

  telegram_link_codes: obj(['codeHash', 'userId', 'expiresAt'], {
    codeHash: str({ pattern: '^[0-9a-f]{64}$', description: 'SHA-256 хеш одноразового кода' }),
    userId: oid,
    expiresAt: date,
  }),

  patients: obj(['fullName', 'iin', 'birthDate', 'gender'], {
    fullName: str({ minLength: 2 }),
    iin: str({ pattern: '^[0-9]{12}$', description: 'ИИН — ровно 12 цифр' }),
    birthDate: date,
    gender: { enum: ['M', 'F'] },
    bloodType: { enum: ['O+', 'O-', 'A+', 'A-', 'B+', 'B-', 'AB+', 'AB-'] },
    contacts: { bsonType: 'object', properties: { phone: str(), email: str(), address: str() } },
    allergies: arrayOf(str()),
    // Койка: либо null, либо объект со всеми тремя полями
    bed: {
      oneOf: [
        { bsonType: 'null' },
        obj(['departmentId', 'ward', 'bedNo'], { departmentId: oid, ward: num({ minimum: 1 }), bedNo: num({ minimum: 1 }) }),
      ],
    },
    vitalNorms: {
      bsonType: 'object',
      properties: {
        pulse: arrayOf(num()), // ровно два числа: [min, max]
        temp: arrayOf(num()),
        spo2Min: num({ minimum: 50, maximum: 100 }),
      },
    },
  }),

  doctors: obj(['fullName', 'specialty', 'departmentId'], {
    fullName: str({ minLength: 2 }),
    specialty: str({ minLength: 2 }),
    departmentId: oid,
    schedule: arrayOf(
      obj(['weekday', 'from', 'to', 'slotMinutes'], {
        weekday: num({ minimum: 0, maximum: 6 }),
        from: str({ pattern: TIME }),
        to: str({ pattern: TIME }),
        slotMinutes: num({ minimum: 5, maximum: 120 }),
      }),
    ),
    cabinet: str(),
  }),

  departments: obj(['name'], {
    name: str({ minLength: 2 }),
    headDoctorId: oidOrNull,
    wards: arrayOf(
      obj(['number', 'beds'], {
        number: num({ minimum: 1 }),
        beds: arrayOf(obj(['no', 'occupied'], { no: num({ minimum: 1 }), occupied: bool })),
      }),
    ),
  }),

  appointments: obj(['patientId', 'doctorId', 'startsAt', 'status'], {
    patientId: oid,
    doctorId: oid,
    startsAt: date,
    status: { enum: ['booked', 'done', 'cancelled'] },
    reason: str({ maxLength: 500 }),
  }),

  medical_records: obj(['patientId', 'doctorId', 'visitDate'], {
    patientId: oid,
    doctorId: oid,
    appointmentId: oidOrNull,
    visitDate: date,
    complaints: str(),
    diagnoses: arrayOf(
      obj(['code', 'title'], {
        code: str({ pattern: '^[A-Z][0-9]{2}(\\.[0-9]{1,2})?$', description: 'код МКБ-10' }),
        title: str(),
        primary: bool,
      }),
    ),
    prescriptions: arrayOf(
      obj(['drug', 'dose', 'perDay', 'days'], {
        drug: str(),
        dose: str(),
        perDay: num({ minimum: 1, maximum: 24 }),
        days: num({ minimum: 1, maximum: 365 }),
      }),
    ),
    labResults: arrayOf(obj(['test', 'value'], { test: str(), value: num(), unit: str(), normRange: str() })),
  }),

  alerts: obj(['patientId', 'type', 'value', 'level', 'createdAt'], {
    patientId: oid,
    type: { enum: ['pulse_high', 'pulse_low', 'temp_high', 'temp_low', 'spo2_low'] },
    value: num(),
    level: { enum: ['warning', 'critical'] },
    createdAt: date,
    acknowledgedBy: oidOrNull,
    acknowledgedAt: { bsonType: ['date', 'null'] },
  }),
};

// Применяет валидаторы ко всем коллекциям (кроме vitals).
// validationLevel 'strict' — проверять все вставки и обновления;
// validationAction 'error' — отклонять неверный документ, а не просто писать предупреждение в лог.
async function applyValidators(db = mongoose.connection.db) {
  for (const [collection, schema] of Object.entries(schemas)) {
    await db.command({
      collMod: collection,
      validator: { $jsonSchema: schema },
      validationLevel: 'strict',
      validationAction: 'error',
    });
  }
  return Object.keys(schemas);
}

module.exports = { applyValidators, schemas };

// Запуск из командной строки (а не через require из другого скрипта)
if (require.main === module) {
  const { connectDB, disconnectDB } = require('../src/config/db');
  (async () => {
    await connectDB();
    const names = await applyValidators();
    console.log(`Валидаторы $jsonSchema применены: ${names.join(', ')}`);
    console.log('vitals — без валидатора: MongoDB не поддерживает их на time-series коллекциях');
    await disconnectDB();
  })().catch(async (err) => {
    console.error('Ошибка применения валидаторов:', err.message);
    await disconnectDB();
    process.exit(1);
  });
}
