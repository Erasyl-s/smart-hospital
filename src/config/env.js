// Загрузка и проверка переменных окружения.
// Все остальные модули берут настройки только отсюда, а не из process.env напрямую —
// так список обязательных настроек виден в одном месте.
require('dotenv').config({ quiet: true });

// Часовой пояс больницы. Расписание врачей хранится как «09:00–13:00» без даты,
// поэтому сервер должен считать время в поясе больницы, а не в поясе хостинга (часто UTC).
// Можно переопределить переменной TZ в .env
process.env.TZ = process.env.TZ || 'Asia/Almaty';

function required(name) {
  const value = process.env[name];
  if (!value) {
    // Это ошибка настройки, а не баг в коде — трассировка стека не нужна, хватит понятного сообщения
    console.error(`Не задана переменная окружения ${name}. Создайте файл .env в корне проекта по образцу .env.example`);
    process.exit(1);
  }
  return value;
}

module.exports = {
  mongodbUri: required('MONGODB_URI'),
  // Секрет подписи JWT читаем лениво (через getter): скриптам seed/init-db он не нужен,
  // а сервер обратится к нему при первом входе и получит понятную ошибку, если секрета нет
  get jwtSecret() {
    return required('JWT_SECRET');
  },
  port: Number(process.env.PORT) || 3000,
  // В продакшене (за HTTPS) cookie помечается secure — браузер отправит её только по HTTPS
  isProduction: process.env.NODE_ENV === 'production',
  // Токен Telegram-бота (выдаёт @BotFather). Необязательный: без него сайт работает,
  // просто без уведомлений в Telegram. Читаем при каждом обращении — так его можно подменить в тестах
  get telegramToken() {
    return process.env.TELEGRAM_BOT_TOKEN || '';
  },
  // Публичный адрес сайта (например, ссылка туннеля) — для кнопки «Открыть» в сообщении бота.
  // Без него кнопки нет: ссылка на localhost с телефона не откроется
  get appUrl() {
    return (process.env.APP_URL || '').replace(/\/$/, '');
  },
};
