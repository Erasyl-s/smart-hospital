// Единый обработчик ошибок: превращает любые ошибки в JSON-ответ { error: '...' }.
// Express 5 сам передаёт сюда ошибки из async-обработчиков, try/catch в маршрутах не нужен.

// Ошибка с HTTP-статусом, которую бросают сервисы: throw new HttpError(404, 'Пациент не найден').
// code — необязательный машинный код для фронтенда, например 'blocked'
class HttpError extends Error {
  constructor(status, message, code) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

function notFound(req, res) {
  res.status(404).json({ error: 'Маршрут не найден' });
}

// eslint-disable-next-line no-unused-vars
function errorHandler(err, req, res, next) {
  // Ошибка валидации Mongoose — собираем сообщения по всем полям
  if (err.name === 'ValidationError') {
    const details = Object.values(err.errors).map((e) => e.message);
    return res.status(400).json({ error: 'Некорректные данные', details });
  }
  // Нарушение уникального индекса (код 11000) — например, логин уже занят
  if (err.code === 11000) {
    const fields = Object.keys(err.keyValue || {}).join(', ');
    return res.status(409).json({ error: `Запись с таким значением уже существует (${fields})` });
  }
  // Тело запроса — не JSON или слишком большое (ошибки express.json)
  if (err.type === 'entity.parse.failed') {
    return res.status(400).json({ error: 'Тело запроса должно быть корректным JSON' });
  }
  if (err.type === 'entity.too.large') {
    return res.status(413).json({ error: 'Слишком большой запрос' });
  }
  // Неверный ObjectId в параметрах запроса
  if (err.name === 'CastError') {
    return res.status(400).json({ error: `Некорректное значение поля ${err.path}` });
  }

  const status = err.status || 500;
  if (status === 500) console.error(err);
  res.status(status).json({
    error: status === 500 ? 'Внутренняя ошибка сервера' : err.message,
    ...(err instanceof HttpError && err.code && { code: err.code }),
  });
}

module.exports = { HttpError, notFound, errorHandler };
