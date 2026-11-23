// Коллекция telegram_link_codes — одноразовые коды для привязки Telegram к учётке врача.
// Врач нажимает «Подключить Telegram» → создаётся код → ссылка t.me/бот?start=КОД →
// бот получает код, привязывает чат к учётке и сразу удаляет код.
const { Schema, model } = require('mongoose');

const linkCodeSchema = new Schema(
  {
    // Храним не сам код, а его SHA-256 хеш: даже если кто-то прочитает коллекцию,
    // по хешу нельзя восстановить ссылку и привязать свой Telegram к чужой учётке
    codeHash: { type: String, required: true },
    userId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    expiresAt: { type: Date, required: true },
  },
  { versionKey: false },
);

linkCodeSchema.index({ codeHash: 1 }, { unique: true });
// TTL-индекс: MongoDB сама удаляет документ, когда наступает expiresAt
// (expireAfterSeconds: 0 — «удалить сразу в момент, указанный в поле»).
// Фоновая очистка идёт примерно раз в минуту, поэтому срок дополнительно проверяем в коде
linkCodeSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });
// Старые коды врача удаляются при создании нового
linkCodeSchema.index({ userId: 1 });

module.exports = model('TelegramLinkCode', linkCodeSchema, 'telegram_link_codes');
