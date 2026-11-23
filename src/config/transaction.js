// Помощник для транзакций MongoDB.
// Использование:
//   const result = await withTransaction(async (session) => {
//     await A.create([{...}], { session });
//     await B.updateOne({...}, {...}, { session });
//     return что-то;
//   });
// Все операции с переданной session либо применяются вместе (commit), либо ни одна (abort).
// Транзакции работают только на replica set — поэтому в проекте кластер Atlas, а не одиночный сервер.
const mongoose = require('mongoose');

async function withTransaction(fn) {
  const session = await mongoose.startSession();
  try {
    let result;
    // withTransaction драйвера сам делает commit, при ошибке — abort,
    // а при временных сбоях (например, конфликт записи двух транзакций) повторяет fn заново
    await session.withTransaction(async () => {
      result = await fn(session);
    });
    return result;
  } finally {
    await session.endSession();
  }
}

module.exports = { withTransaction };
