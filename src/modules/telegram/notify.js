// Отправка тревог врачам в Telegram.
// Вызывается из alerts/service.js сразу после создания тревоги — и в сервере, и в симуляторе
// (тревоги создаёт тот процесс, который пишет показания; токен бота есть у обоих).
const api = require('./api');
const User = require('../auth/model');
const Doctor = require('../doctors/model');
const Department = require('../departments/model');
const env = require('../../config/env');

// В Telegram уходят только критичные тревоги (в том числе эскалация warning → critical).
// Предупреждения видны на сайте — так врачи не привыкнут игнорировать бота из-за потока сообщений
const NOTIFY_LEVELS = ['critical'];

const TYPE_LABELS = {
  pulse_high: ['Высокий пульс', 'уд/мин'],
  pulse_low: ['Низкий пульс', 'уд/мин'],
  temp_high: ['Высокая температура', '°C'],
  temp_low: ['Низкая температура', '°C'],
  spo2_low: ['Низкая сатурация SpO₂', '%'],
};

function normText(type, norms) {
  if (type.startsWith('pulse')) return `норма ${norms.pulse[0]}–${norms.pulse[1]}`;
  if (type.startsWith('temp')) return `норма ${norms.temp[0]}–${norms.temp[1]} °C`;
  return `норма от ${norms.spo2Min}%`;
}

// Текст сообщения. ФИО пациента НЕ отправляем: Telegram — сторонний сервис, а это медицинские данные.
// Палаты и койки врачу отделения достаточно, чтобы понять, к кому идти
function alertText(alert, patient, departmentName) {
  const [label, unit] = TYPE_LABELS[alert.type];
  const time = alert.createdAt.toLocaleTimeString('ru-RU', { timeZone: process.env.TZ, hour: '2-digit', minute: '2-digit' });
  return [
    '‼️ <b>Критическая тревога</b>',
    `${api.escapeHtml(departmentName)} · палата ${patient.bed.ward}, койка ${patient.bed.bedNo}`,
    `${label}: <b>${alert.value} ${unit}</b> (${normText(alert.type, patient.vitalNorms)})`,
    `🕑 ${time}`,
  ].join('\n');
}

function alertKeyboard(alert) {
  const rows = [[{ text: '✅ Принять', callback_data: `ack:${alert._id}` }]];
  // Кнопка-ссылка только если сайт доступен извне (APP_URL): localhost с телефона не откроется
  if (env.appUrl) rows.push([{ text: 'Открыть на сайте', url: `${env.appUrl}/doctor` }]);
  return { inline_keyboard: rows };
}

// Получатели — врачи отделения, где лежит пациент, с привязанным Telegram и не заблокированные
async function recipients(departmentId) {
  const doctorIds = await Doctor.find({ departmentId }).distinct('_id');
  return User.find({
    role: 'doctor',
    profileId: { $in: doctorIds },
    telegramChatId: { $exists: true },
    blocked: { $ne: true },
  }).select('telegramChatId').lean();
}

// Возвращает число отправленных сообщений (для тестов и логов)
async function notifyAlert(alert, patient) {
  if (!api.isEnabled() || !NOTIFY_LEVELS.includes(alert.level) || !patient.bed) return 0;

  const [users, department] = await Promise.all([
    recipients(patient.bed.departmentId),
    Department.findById(patient.bed.departmentId).select('name').lean(),
  ]);
  if (!users.length) return 0;

  const text = alertText(alert, patient, department?.name ?? 'Отделение');
  const results = await Promise.allSettled(users.map((u) => api.call('sendMessage', {
    chat_id: u.telegramChatId,
    text,
    parse_mode: 'HTML',
    reply_markup: alertKeyboard(alert),
  })));

  // Врач заблокировал бота в Telegram (ошибка 403) — отвязываем, чтобы не слать в пустоту
  await Promise.all(results.map((r, i) => (r.status === 'rejected' && r.reason.telegramCode === 403
    ? User.updateOne({ _id: users[i]._id }, { $unset: { telegramChatId: '', telegramLinkedAt: '' } })
    : null)));
  for (const r of results) if (r.status === 'rejected' && r.reason.telegramCode !== 403) console.error('Telegram:', r.reason.message);

  return results.filter((r) => r.status === 'fulfilled').length;
}

module.exports = { NOTIFY_LEVELS, TYPE_LABELS, notifyAlert, alertText };
