// Инициализация БД: явно создаёт все коллекции (vitals — как time-series),
// синхронизирует индексы с описанием в моделях и применяет валидаторы $jsonSchema.
// Запуск: npm run db:init
// Скрипт безопасен для повторного запуска: существующие данные не удаляются.
const mongoose = require('mongoose');
const models = require('../src/models');
const { applyValidators } = require('./validators');

// Создаёт коллекции и индексы. Используется здесь и в seed.js (после очистки БД)
async function initCollections() {
  for (const Model of Object.values(models)) {
    // createCollection применяет опции схемы (timeseries, expireAfterSeconds).
    // Если коллекция уже есть, MongoDB вернёт ошибку 48 — это нормально, пропускаем
    try {
      await Model.createCollection();
    } catch (err) {
      if (err.code !== 48) throw err;
    }
    // syncIndexes создаёт недостающие индексы и удаляет те, которых больше нет в схеме
    await Model.syncIndexes();
  }
  await applyValidators();
}

// Печатает, что получилось в самой БД (а не в коде) — это и есть проверка
async function printSummary() {
  const db = mongoose.connection.db;
  const infos = await db.listCollections().toArray();
  const byName = Object.fromEntries(infos.map((i) => [i.name, i]));

  for (const Model of Object.values(models)) {
    const name = Model.collection.collectionName;
    const info = byName[name];
    const parts = [info?.type === 'timeseries' ? `time-series, TTL ${info.options.expireAfterSeconds} с` : 'обычная'];
    if (info?.options?.validator?.$jsonSchema) parts.push('валидатор $jsonSchema');
    console.log(`\n${name} (${parts.join(', ')})`);

    const indexes = await db.collection(name).indexes();
    for (const idx of indexes) {
      const flags = [
        idx.unique && 'unique',
        idx.expireAfterSeconds !== undefined && `TTL ${idx.expireAfterSeconds} с`,
        idx.partialFilterExpression && `partial ${JSON.stringify(idx.partialFilterExpression)}`,
      ].filter(Boolean).join(', ');
      console.log(`  ${idx.name}${flags ? `  [${flags}]` : ''}`);
    }
  }
}

module.exports = { initCollections };

if (require.main === module) {
  const { connectDB, disconnectDB } = require('../src/config/db');
  (async () => {
    await connectDB();
    await initCollections();
    await printSummary();
    await disconnectDB();
  })().catch(async (err) => {
    console.error('Ошибка инициализации БД:', err.message);
    await disconnectDB();
    process.exit(1);
  });
}
