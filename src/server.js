// Точка входа: подключаемся к БД, затем запускаем HTTP-сервер.
const env = require('./config/env');
// Проверяем секрет JWT сразу при старте, а не при первом входе пользователя
env.jwtSecret; // eslint-disable-line no-unused-expressions
const app = require('./app');
const { port } = env;
const { connectDB } = require('./config/db');

// Подключаем все модели, чтобы Mongoose знал о коллекциях с самого старта
require('./models');

async function start() {
  try {
    await connectDB();
    app.listen(port, () => {
      console.log(`Сервер запущен: http://localhost:${port}`);
    });
    // Подписка на изменения коллекции alerts (Change Stream) — тревоги на сайте в реальном времени
    require('./modules/alerts/stream').startAlertStream();
    // Telegram-бот — только если в .env есть токен; без него сайт работает как обычно
    if (env.telegramToken) require('./modules/telegram/bot').startPolling();
    else console.log('Telegram-бот выключен: нет TELEGRAM_BOT_TOKEN в .env');
  } catch (err) {
    console.error('Не удалось запустить сервер:', err.message);
    process.exit(1);
  }
}

start();
