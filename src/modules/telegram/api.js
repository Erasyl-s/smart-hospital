// Минимальный клиент Telegram Bot API без сторонних библиотек.
// Bot API — это обычные HTTPS-запросы: POST https://api.telegram.org/bot<ТОКЕН>/<метод> с JSON-телом,
// ответ { ok: true, result } или { ok: false, description }.
// Документация: https://core.telegram.org/bots/api
const env = require('../../config/env');

const isEnabled = () => Boolean(env.telegramToken);

// Вызов метода Bot API. timeoutMs — для long polling (getUpdates ждёт новые сообщения до 30 с)
async function call(method, params = {}, { timeoutMs = 15000 } = {}) {
  if (!isEnabled()) throw new Error('Telegram-бот не настроен: нет TELEGRAM_BOT_TOKEN');
  const res = await fetch(`https://api.telegram.org/bot${env.telegramToken}/${method}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(params),
    signal: AbortSignal.timeout(timeoutMs),
  });
  const data = await res.json();
  if (!data.ok) {
    const err = new Error(`Telegram ${method}: ${data.description}`);
    err.telegramCode = data.error_code;
    throw err;
  }
  return data.result;
}

// Имя бота (@username) нужно для ссылки t.me/<имя>?start=КОД. Узнаём один раз через getMe
let botUsername = null;
async function getBotUsername() {
  if (!botUsername) botUsername = (await module.exports.call('getMe')).username;
  return botUsername;
}

// Экранирование для parse_mode: 'HTML' — в тексте сообщений могут быть символы < > &
const escapeHtml = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

// Вызовы идут через module.exports.call — в тестах этот метод подменяется заглушкой,
// и настоящие запросы в Telegram не уходят
module.exports = { isEnabled, call, getBotUsername, escapeHtml };
