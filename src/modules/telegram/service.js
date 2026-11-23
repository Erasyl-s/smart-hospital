// Привязка Telegram к учётке врача по одноразовому коду.
//
// 1. Врач на сайте нажимает «Подключить Telegram» → createLinkCode создаёт случайный код
//    (живёт 10 минут) и возвращает ссылку t.me/<бот>?start=<код>.
// 2. Врач открывает ссылку и жмёт Start → Telegram присылает боту сообщение «/start <код>».
// 3. linkByCode находит и СРАЗУ удаляет код (одноразовость), записывает chat_id в учётку.
const crypto = require('node:crypto');
const LinkCode = require('./model');
const User = require('../auth/model');
const api = require('./api');
const { HttpError } = require('../../middleware/errorHandler');
const { withTransaction } = require('../../config/transaction');

const CODE_TTL_MINUTES = 10;

const hashCode = (code) => crypto.createHash('sha256').update(code).digest('hex');

async function getStatus(userId) {
  const user = await User.findById(userId).select('telegramChatId telegramLinkedAt').lean();
  return {
    botAvailable: api.isEnabled(),
    linked: Boolean(user?.telegramChatId),
    linkedAt: user?.telegramLinkedAt ?? null,
  };
}

async function createLinkCode(userId) {
  if (!api.isEnabled()) throw new HttpError(503, 'Telegram-бот не настроен на сервере');
  // 16 случайных байт → 22 символа base64url: A–Z, a–z, 0–9, «-» и «_» — ровно те символы,
  // которые Telegram разрешает в параметре start. Угадать такой код перебором невозможно
  const code = crypto.randomBytes(16).toString('base64url');
  const expiresAt = new Date(Date.now() + CODE_TTL_MINUTES * 60 * 1000);

  await LinkCode.deleteMany({ userId }); // предыдущие неиспользованные коды больше не действуют
  await LinkCode.create({ codeHash: hashCode(code), userId, expiresAt });

  const username = await api.getBotUsername();
  return { url: `https://t.me/${username}?start=${code}`, expiresAt };
}

// Вызывается ботом при «/start <код>». Возвращает учётку врача или null, если код неверный/устарел
async function linkByCode(code, chatId) {
  // findOneAndDelete — найти и удалить ОДНОЙ атомарной операцией: если код придёт дважды
  // одновременно, сработает только первый раз. Срок проверяем сами: TTL-индекс чистит не мгновенно
  const linkCode = await LinkCode.findOneAndDelete({ codeHash: hashCode(code), expiresAt: { $gt: new Date() } }).lean();
  if (!linkCode) return null;

  // Два изменения в одной транзакции: отвязать этот чат от прежней учётки (если был привязан)
  // и привязать к новой. Иначе уникальный индекс по telegramChatId отклонил бы вторую операцию
  return withTransaction(async (session) => {
    await User.updateMany(
      { telegramChatId: chatId, _id: { $ne: linkCode.userId } },
      { $unset: { telegramChatId: '', telegramLinkedAt: '' } },
      { session },
    );
    return User.findOneAndUpdate(
      { _id: linkCode.userId, blocked: { $ne: true } },
      { $set: { telegramChatId: chatId, telegramLinkedAt: new Date() } },
      { session, returnDocument: 'after' },
    ).populate('profileId', 'fullName').lean();
  });
}

// Отвязка с сайта (по учётке) или командой /stop в боте (по chat_id)
async function unlink(filter) {
  const res = await User.updateOne(filter, { $unset: { telegramChatId: '', telegramLinkedAt: '' } });
  return res.modifiedCount > 0;
}

module.exports = { CODE_TTL_MINUTES, hashCode, getStatus, createLinkCode, linkByCode, unlink };
