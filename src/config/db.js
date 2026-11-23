// Подключение к MongoDB через Mongoose.
const dns = require('node:dns');
const mongoose = require('mongoose');
const { mongodbUri } = require('./env');

// Строгий режим запросов: поля, которых нет в схеме, не попадают в фильтры
mongoose.set('strictQuery', true);

// Публичные DNS-серверы для запасного варианта (Cloudflare и Google)
const FALLBACK_DNS = ['1.1.1.1', '8.8.8.8'];

function connect() {
  return mongoose.connect(mongodbUri, {
    serverSelectionTimeoutMS: 10000, // не ждать бесконечно, если кластер недоступен
  });
}

async function connectDB() {
  try {
    await connect();
  } catch (err) {
    // Строка mongodb+srv:// требует DNS-запроса типа SRV, чтобы узнать адреса серверов кластера.
    // Некоторые роутеры и точки доступа (например, раздача интернета с iPhone) отвечают на такой
    // запрос так, что резолвер Node.js его не принимает (querySrv EBADRESP / ECONNREFUSED).
    // В этом случае один раз повторяем подключение через публичные DNS-серверы.
    if (!/querySrv/.test(err.message)) throw err;
    console.warn(`DNS сети не ответил на SRV-запрос (${err.code || err.message}), пробую через ${FALLBACK_DNS.join(', ')}`);
    dns.setServers(FALLBACK_DNS);
    await connect();
  }
  const { host, name } = mongoose.connection;
  console.log(`MongoDB подключена: ${host}, база «${name}»`);
  return mongoose.connection;
}

async function disconnectDB() {
  await mongoose.disconnect();
}

module.exports = { connectDB, disconnectDB };
