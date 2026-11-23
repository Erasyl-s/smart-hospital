// Telegram-бот: принимает команды и нажатия кнопок.
//
// Работает через long polling: сервер сам спрашивает Telegram «есть новые сообщения?» (getUpdates),
// а Telegram держит запрос открытым до 30 секунд, пока что-то не придёт. Поэтому бот работает
// и на локальном компьютере — не нужен публичный адрес, как для webhook.
// Получать обновления может только ОДИН процесс на бота — бот запускается в server.js,
// а симулятор только отправляет сообщения (это можно из любого процесса).
const api = require('./api');
const link = require('./service');
const { alertText } = require('./notify');
const alerts = require('../alerts/service');
const Alert = require('../alerts/model');
const Patient = require('../patients/model');
const Department = require('../departments/model');
const User = require('../auth/model');

const HELP = 'Это бот Smart Hospital — уведомления о критичных тревогах для врачей.\n'
  + 'Чтобы подключиться, нажмите «Telegram» в кабинете врача на сайте.\n'
  + 'Отключить уведомления — /stop';

const reply = (chatId, text) => api.call('sendMessage', { chat_id: chatId, text, parse_mode: 'HTML' });
const hhmm = (d) => new Date(d).toLocaleTimeString('ru-RU', { timeZone: process.env.TZ, hour: '2-digit', minute: '2-digit' });

// ---------- Команды ----------
async function handleMessage(message) {
  if (message.chat.type !== 'private' || typeof message.text !== 'string') return; // только личные чаты
  const chatId = message.chat.id;
  const [command, payload] = message.text.trim().split(/\s+/, 2);

  if (command === '/start' && payload) {
    const user = await link.linkByCode(payload, chatId);
    if (!user) {
      return reply(chatId, 'Ссылка недействительна или устарела (она живёт 10 минут и срабатывает один раз).\n'
        + 'Нажмите «Telegram» в кабинете врача на сайте ещё раз.');
    }
    const name = user.profileId?.fullName ?? user.login;
    return reply(chatId, `✅ Готово, ${api.escapeHtml(name)}!\n`
      + 'Сюда будут приходить критичные тревоги по пациентам вашего отделения.\nОтключить — /stop');
  }
  if (command === '/stop') {
    const unlinked = await link.unlink({ telegramChatId: chatId });
    return reply(chatId, unlinked ? 'Уведомления отключены. Подключить снова можно на сайте.' : 'Этот чат не был подключён.');
  }
  return reply(chatId, HELP);
}

// ---------- Кнопка «Принять» ----------
// Пересобираем текст сообщения из БД и дописываем, кто и когда принял тревогу; кнопки убираем
async function markAccepted(cq, alertId) {
  const alert = await Alert.findById(alertId).populate('acknowledgedBy', 'fullName').lean();
  const patient = await Patient.findById(alert.patientId).select('bed vitalNorms').lean();
  if (!patient?.bed) return;
  const department = await Department.findById(patient.bed.departmentId).select('name').lean();
  const text = `${alertText(alert, patient, department?.name ?? 'Отделение')}\n\n`
    + `✅ Принята: ${api.escapeHtml(alert.acknowledgedBy?.fullName ?? 'врач')} в ${hhmm(alert.acknowledgedAt)}`;
  await api.call('editMessageText', {
    chat_id: cq.message.chat.id,
    message_id: cq.message.message_id,
    text,
    parse_mode: 'HTML',
    reply_markup: { inline_keyboard: [] },
  });
}

async function handleCallback(cq) {
  const answer = (text, showAlert = false) => api.call('answerCallbackQuery', { callback_query_id: cq.id, text, show_alert: showAlert });
  const match = /^ack:([0-9a-f]{24})$/.exec(cq.data ?? '');
  if (!match) return answer('Неизвестная команда');
  const alertId = match[1];

  // Кто нажал — определяем по chat_id, привязанному к учётке. Подделать chat_id нельзя:
  // обновления приходят от самого Telegram по нашему секретному токену
  const user = await User.findOne({ telegramChatId: cq.message.chat.id, role: 'doctor' }).select('profileId blocked').lean();
  if (!user || user.blocked) return answer('Этот Telegram не привязан к активной учётке врача', true);

  try {
    // Та же функция, что и кнопка «Принять» на сайте: та же проверка прав и та же атомарность
    await alerts.acknowledge({ id: String(user._id), role: 'doctor', profileId: String(user.profileId) }, alertId);
    await answer('Тревога принята');
  } catch (err) {
    if (err.status === 409) {
      await answer('Эту тревогу уже принял другой врач');
    } else {
      return answer(err.status ? err.message : 'Не удалось принять тревогу', true);
    }
  }
  await markAccepted(cq, alertId);
}

async function handleUpdate(update) {
  if (update.message) return handleMessage(update.message);
  if (update.callback_query) return handleCallback(update.callback_query);
  return undefined;
}

// ---------- Цикл получения обновлений ----------
function startPolling() {
  let running = true;
  let offset = 0; // id следующего обновления: Telegram отдаёт только новые, старые считаются прочитанными
  const sleep = (ms) => new Promise((r) => { setTimeout(r, ms); });

  (async () => {
    try {
      await api.call('deleteWebhook'); // если у бота когда-то был webhook, getUpdates не работал бы
      console.log(`Telegram-бот @${await api.getBotUsername()} запущен`);
    } catch (err) {
      if (err.telegramCode === 401) {
        console.error('Telegram: неверный TELEGRAM_BOT_TOKEN — бот не запущен');
        return;
      }
      console.error('Telegram:', err.message);
    }

    while (running) {
      try {
        const updates = await api.call(
          'getUpdates',
          { offset, timeout: 30, allowed_updates: ['message', 'callback_query'] },
          { timeoutMs: 40000 },
        );
        for (const update of updates) {
          offset = update.update_id + 1;
          await handleUpdate(update).catch((err) => console.error('Telegram, обработка:', err.message));
        }
      } catch (err) {
        if (!running) break;
        if (err.telegramCode === 409) console.error('Telegram: бот уже запущен в другом процессе (второй сервер?)');
        else console.error('Telegram:', err.message);
        await sleep(5000); // сеть пропала — пробуем снова через 5 секунд
      }
    }
  })();

  return () => { running = false; };
}

module.exports = { handleUpdate, startPolling };
