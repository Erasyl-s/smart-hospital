// Коллекция users — учётные записи для входа в систему.
// Персональные данные хранятся не здесь, а в профиле (patients или doctors), на который ссылается profileId.
const { Schema, model } = require('mongoose');

const ROLES = ['patient', 'doctor', 'admin'];

const userSchema = new Schema(
  {
    login: {
      type: String,
      required: [true, 'Логин обязателен'],
      trim: true,
      lowercase: true,
      minlength: [3, 'Логин должен быть не короче 3 символов'],
    },
    passwordHash: { type: String, required: true }, // bcrypt-хеш, сам пароль не храним
    role: {
      type: String,
      required: true,
      enum: { values: ROLES, message: 'Неизвестная роль: {VALUE}' },
    },
    // Ссылка на профиль: patients для пациента, doctors для врача, у админа профиля нет.
    // refPath выбирает коллекцию по полю profileModel
    profileId: { type: Schema.Types.ObjectId, refPath: 'profileModel', default: null },
    profileModel: { type: String, enum: ['Patient', 'Doctor', null], default: null },
    // Блокировка администратором: войти нельзя, уже открытые сессии отключаются при следующем запросе
    blocked: { type: Boolean, default: false },
    blockedAt: { type: Date, default: null },
    // Привязанный Telegram (id чата с ботом) — для уведомлений о тревогах.
    // По умолчанию поля нет вовсе; при отвязке оно удаляется ($unset), а не ставится в null —
    // иначе частичный уникальный индекс ниже считал бы все null одинаковыми значениями
    telegramChatId: { type: Number },
    telegramLinkedAt: { type: Date },
  },
  {
    timestamps: { createdAt: true, updatedAt: false }, // только createdAt, как в схеме
    versionKey: false,
  },
);

// Уникальный логин — проверку выполняет сама MongoDB, а не код
userSchema.index({ login: 1 }, { unique: true });
// Один Telegram-чат — одна учётка. Частичный индекс: учитываются только учётки с привязанным Telegram.
// Он же ускоряет поиск врача по chat_id, когда в боте нажимают «Принять»
userSchema.index(
  { telegramChatId: 1 },
  { unique: true, partialFilterExpression: { telegramChatId: { $exists: true } } },
);

module.exports = model('User', userSchema, 'users');
module.exports.ROLES = ROLES;
