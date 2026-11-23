// Тревоги в реальном времени: MongoDB Change Stream → Server-Sent Events.
//
// Change Stream — подписка на изменения коллекции: MongoDB сама сообщает серверу о каждой
// вставке или изменении документа в alerts. Работает, даже если тревогу создал ДРУГОЙ процесс
// (симулятор) или её приняли из Telegram — сигнал идёт от самой базы, а не из нашего кода.
// Change Streams доступны только на replica set (как и транзакции) — поэтому кластер Atlas.
//
// Server-Sent Events (SSE) — браузер открывает одно долгое HTTP-соединение (EventSource),
// а сервер пишет в него события по мере появления. Опрашивать сервер каждые N секунд не нужно.
//
// По потоку уходит только СИГНАЛ «обнови тревоги» (id, уровень, вид события) — без медданных.
// Сами тревоги страница забирает обычным запросом к API со всеми проверками прав.
const Alert = require('./model');
const Patient = require('../patients/model');

const clients = new Set(); // открытые SSE-соединения: { res, role, departmentId }
const HEARTBEAT_MS = 25000; // пустой комментарий раз в 25 с — прокси и туннели не рвут «молчащее» соединение

function addClient(client) {
  clients.add(client);
  return () => clients.delete(client);
}

function send(client, event, data) {
  client.res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
}

// Врачу — только события его отделения, админу — все
function broadcast(payload) {
  for (const client of clients) {
    if (client.role === 'admin' || (payload.departmentId && client.departmentId === payload.departmentId)) {
      send(client, 'alert', payload);
    }
  }
}

// Превращаем событие Change Stream в сигнал для страниц
async function handleChange(change) {
  let kind;
  if (change.operationType === 'insert') kind = 'created';
  else if (change.updateDescription?.updatedFields?.acknowledgedBy) kind = 'acknowledged';
  else return; // другие изменения страницам не интересны

  const alert = change.fullDocument;
  if (!alert) return; // документ успели удалить
  // В тревоге нет отделения — оно у пациента (как и в агрегации №5)
  const patient = await Patient.findById(alert.patientId).select('bed').lean();
  broadcast({
    kind,
    alertId: String(alert._id),
    patientId: String(alert.patientId),
    level: alert.level,
    departmentId: patient?.bed ? String(patient.bed.departmentId) : null,
  });
}

// Запуск подписки. Возвращает функцию остановки (для тестов и корректного выключения)
function startAlertStream() {
  let stream = null;
  let stopped = false;
  let resumeToken = null; // «закладка»: после обрыва продолжаем с того же места, без потерянных событий

  function open() {
    // $match внутри Change Stream — фильтрация на стороне MongoDB: удаления сюда даже не попадут.
    // fullDocument: 'updateLookup' — для изменений MongoDB приложит актуальную версию документа
    stream = Alert.watch(
      [{ $match: { operationType: { $in: ['insert', 'update'] } } }],
      { fullDocument: 'updateLookup', ...(resumeToken && { resumeAfter: resumeToken }) },
    );
    stream.on('change', (change) => {
      resumeToken = change._id;
      handleChange(change).catch((err) => console.error('Поток тревог:', err.message));
    });
    stream.on('error', (err) => {
      console.error('Change Stream тревог прерван:', err.message, '— переподключение через 5 с');
      stream.close().catch(() => {});
      if (!stopped) setTimeout(open, 5000);
    });
  }

  open();
  const heartbeat = setInterval(() => {
    for (const client of clients) client.res.write(': ping\n\n');
  }, HEARTBEAT_MS);

  return async () => {
    stopped = true;
    clearInterval(heartbeat);
    await stream?.close();
  };
}

module.exports = { addClient, send, startAlertStream };
