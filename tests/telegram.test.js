// Тесты Telegram-уведомлений. Настоящий Telegram не используется: api.call подменяется заглушкой,
// которая записывает вызовы — так проверяем, ЧТО и КОМУ бот отправил бы.
process.env.TELEGRAM_BOT_TOKEN = 'test-token'; // до загрузки .env: dotenv не перезаписывает заданные переменные

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const bcrypt = require('bcrypt');

const { connectDB, disconnectDB } = require('../src/config/db');
const app = require('../src/app');
const models = require('../src/models');
const api = require('../src/modules/telegram/api');
const bot = require('../src/modules/telegram/bot');
const link = require('../src/modules/telegram/service');
const vitals = require('../src/modules/vitals/service');
const { startServer, createClient, randomIin } = require('./helpers');

const { User, Patient, Doctor, Department, Alert, Vital, TelegramLinkCode } = models;
const RUN = `test_${Date.now().toString(36)}`;
let server;
let baseUrl;
const request = createClient(() => baseUrl);

// ---------- Заглушка Telegram API ----------
const calls = [];
api.call = async (method, params = {}) => {
  calls.push({ method, params });
  if (method === 'getMe') return { username: 'smart_hospital_test_bot' };
  if (method === 'sendMessage') return { message_id: calls.length };
  return true;
};
const sent = (method, chatId) => calls.filter((c) => c.method === method && (chatId === undefined || c.params.chat_id === chatId));
const lastReply = (chatId) => sent('sendMessage', chatId).at(-1)?.params.text ?? '';
// Уведомление отправляется без await (фоном) — ждём, пока оно появится
async function waitFor(check, ms = 2000) {
  const start = Date.now();
  while (Date.now() - start < ms) {
    if (check()) return true;
    await new Promise((r) => { setTimeout(r, 20); });
  }
  return false;
}

// Имитация сообщения от Telegram
const message = (chatId, text) => bot.handleUpdate({ update_id: 1, message: { chat: { id: chatId, type: 'private' }, text } });
const press = (chatId, data) => bot.handleUpdate({
  update_id: 2,
  callback_query: { id: `q${calls.length}`, data, message: { chat: { id: chatId }, message_id: 77 } },
});

// ---------- Данные ----------
const CHAT_A = 1001; // врач отделения пациента
const CHAT_B = 2002; // врач другого отделения
const CHAT_BLOCKED = 3003; // врач отделения пациента, но заблокирован
const docs = {};
let patient;
const patientIin = randomIin(); // пациент с учёткой — для проверки, что ему маршруты Telegram недоступны

async function makeDoctor(key, departmentId) {
  const doctor = await Doctor.create({ fullName: `${RUN} Врач ${key}`, specialty: 'тест', departmentId });
  const user = await User.create({
    login: `${RUN}_${key}`, passwordHash: await bcrypt.hash('doctor123', 4), role: 'doctor', profileId: doctor._id, profileModel: 'Doctor',
  });
  const { cookie } = await request('POST', '/api/auth/login', { body: { login: user.login, password: 'doctor123' } });
  docs[key] = { doctor, user, cookie };
}

// Привязать Telegram врачу «по-настоящему»: ссылка с сайта → /start КОД в боте
async function linkVia(key, chatId) {
  const res = await request('POST', '/api/telegram/link', { cookie: docs[key].cookie });
  const code = new URL(res.body.url).searchParams.get('start');
  await message(chatId, `/start ${code}`);
  return code;
}

before(async () => {
  await connectDB();
  await Promise.all(Object.values(models).map((M) => M.init()));
  ({ server, baseUrl } = startServer(app));

  const depA = await Department.create({ name: `${RUN} Кардиология`, wards: [{ number: 1, beds: [{ no: 1, occupied: true }] }] });
  const depB = await Department.create({ name: `${RUN} Хирургия` });
  await makeDoctor('a', depA._id);
  await makeDoctor('b', depB._id);
  await makeDoctor('blocked', depA._id);
  patient = await Patient.create({
    fullName: `${RUN} Секретов Пациент`, iin: randomIin(), birthDate: new Date('1970-01-01'), gender: 'M',
    bed: { departmentId: depA._id, ward: 1, bedNo: 1 }, vitalNorms: { pulse: [60, 90], temp: [36, 37.2], spo2Min: 95 },
  });
});

after(async () => {
  const doctorIds = Object.values(docs).map((d) => d.doctor._id);
  await Alert.deleteMany({ patientId: patient._id });
  await Vital.deleteMany({ 'meta.patientId': patient._id });
  await Patient.deleteMany({ $or: [{ _id: patient._id }, { iin: patientIin }] });
  await User.deleteMany({ login: patientIin });
  await TelegramLinkCode.deleteMany({ userId: { $in: Object.values(docs).map((d) => d.user._id) } });
  await Doctor.deleteMany({ _id: { $in: doctorIds } });
  await Department.deleteMany({ name: new RegExp(`^${RUN}`) });
  await User.deleteMany({ login: new RegExp(`^${RUN}`) });
  server.close();
  await disconnectDB();
});

test('статус и ссылка: одноразовый код в ссылке, в БД — только его хеш', async () => {
  const status = await request('GET', '/api/telegram/status', { cookie: docs.a.cookie });
  assert.deepEqual(status.body, { botAvailable: true, linked: false, linkedAt: null });

  const res = await request('POST', '/api/telegram/link', { cookie: docs.a.cookie });
  assert.equal(res.status, 201);
  const m = /^https:\/\/t\.me\/smart_hospital_test_bot\?start=([A-Za-z0-9_-]{22})$/.exec(res.body.url);
  assert.ok(m, res.body.url);

  const saved = await TelegramLinkCode.find({ userId: docs.a.user._id }).lean();
  assert.equal(saved.length, 1);
  assert.notEqual(saved[0].codeHash, m[1], 'сам код в базе не хранится');
  assert.equal(saved[0].codeHash, link.hashCode(m[1]));

  await request('POST', '/api/telegram/link', { cookie: docs.a.cookie });
  assert.equal(await TelegramLinkCode.countDocuments({ userId: docs.a.user._id }), 1, 'новый код заменяет старый');
});

test('/start КОД привязывает чат; код одноразовый; просроченный не работает', async () => {
  const code = await linkVia('a', CHAT_A);
  assert.match(lastReply(CHAT_A), /Готово/);
  assert.equal((await User.findById(docs.a.user._id)).telegramChatId, CHAT_A);
  assert.equal(await TelegramLinkCode.countDocuments({ userId: docs.a.user._id }), 0, 'код удалён после использования');

  await message(9999, `/start ${code}`);
  assert.match(lastReply(9999), /недействительна/, 'второй раз тот же код не срабатывает');

  await TelegramLinkCode.create({ codeHash: link.hashCode('expired-code'), userId: docs.b.user._id, expiresAt: new Date(Date.now() - 1000) });
  await message(CHAT_B, '/start expired-code');
  assert.match(lastReply(CHAT_B), /недействительна/);
  assert.equal((await User.findById(docs.b.user._id)).telegramChatId, undefined);

  const status = await request('GET', '/api/telegram/status', { cookie: docs.a.cookie });
  assert.equal(status.body.linked, true);

  const reg = await request('POST', '/api/auth/register', {
    body: { iin: patientIin, password: 'secret123', fullName: `${RUN} Пациент`, birthDate: '1990-01-01', gender: 'F' },
  });
  assert.equal((await request('GET', '/api/telegram/status', { cookie: reg.cookie })).status, 403, 'пациенту Telegram-маршруты недоступны');
});

test('критичная тревога уходит врачам отделения: без ФИО, с кнопкой «Принять»; warning — нет', async () => {
  await linkVia('b', CHAT_B);
  await linkVia('blocked', CHAT_BLOCKED);
  await User.updateOne({ _id: docs.blocked.user._id }, { $set: { blocked: true } });
  calls.length = 0;

  const { alerts } = await vitals.addReading({ patient, pulse: 130 });
  assert.equal(alerts[0].level, 'critical');
  assert.ok(await waitFor(() => sent('sendMessage', CHAT_A).length === 1), 'врачу отделения отправлено');

  const msg = sent('sendMessage', CHAT_A)[0].params;
  assert.match(msg.text, /палата 1, койка 1/);
  assert.match(msg.text, /Высокий пульс: <b>130 уд\/мин<\/b> \(норма 60–90\)/);
  assert.ok(!msg.text.includes('Секретов'), 'ФИО пациента в Telegram не уходит');
  assert.equal(msg.reply_markup.inline_keyboard[0][0].callback_data, `ack:${alerts[0]._id}`);

  assert.equal(sent('sendMessage', CHAT_B).length, 0, 'врачу другого отделения — нет');
  assert.equal(sent('sendMessage', CHAT_BLOCKED).length, 0, 'заблокированному врачу — нет');

  calls.length = 0;
  const warn = await vitals.addReading({ patient, spo2: 93 });
  assert.equal(warn.alerts[0].level, 'warning');
  assert.equal(await waitFor(() => sent('sendMessage').length > 0, 300), false, 'предупреждения в Telegram не отправляются');
});

test('кнопка «Принять»: принимает тревогу от имени врача, повторно — «уже принята», чужой чат — отказ', async () => {
  const alert = await Alert.findOne({ patientId: patient._id, level: 'critical', acknowledgedBy: null });

  calls.length = 0;
  await press(9999, `ack:${alert._id}`);
  assert.equal(sent('answerCallbackQuery')[0].params.show_alert, true, 'непривязанный чат получает отказ');
  assert.equal((await Alert.findById(alert._id)).acknowledgedBy, null);

  calls.length = 0;
  await press(CHAT_B, `ack:${alert._id}`);
  assert.match(sent('answerCallbackQuery')[0].params.text, /Нет доступа/, 'врач другого отделения не может принять');

  calls.length = 0;
  await press(CHAT_A, `ack:${alert._id}`);
  const saved = await Alert.findById(alert._id);
  assert.equal(String(saved.acknowledgedBy), String(docs.a.doctor._id));
  assert.equal(sent('answerCallbackQuery')[0].params.text, 'Тревога принята');
  const edit = sent('editMessageText')[0].params;
  assert.match(edit.text, /Принята: .*Врач a/);
  assert.deepEqual(edit.reply_markup.inline_keyboard, [], 'кнопка убрана');

  calls.length = 0;
  await press(CHAT_A, `ack:${alert._id}`);
  assert.match(sent('answerCallbackQuery')[0].params.text, /уже принял/);
});

test('перепривязка чата к другой учётке (транзакция), /stop и отключение с сайта', async () => {
  // Чат CHAT_B (сейчас у врача b) привязываем к врачу a — у врача b он должен отвязаться
  await linkVia('a', CHAT_B);
  assert.equal((await User.findById(docs.a.user._id)).telegramChatId, CHAT_B);
  assert.equal((await User.findById(docs.b.user._id)).telegramChatId, undefined, 'у прежнего владельца чат отвязан');

  await message(CHAT_B, '/stop');
  assert.match(lastReply(CHAT_B), /отключены/);
  assert.equal((await User.findById(docs.a.user._id)).telegramChatId, undefined);

  await linkVia('b', CHAT_B);
  const del = await request('DELETE', '/api/telegram/link', { cookie: docs.b.cookie });
  assert.equal(del.status, 200);
  assert.equal((await User.findById(docs.b.user._id)).telegramChatId, undefined);

  await message(CHAT_B, 'привет');
  assert.match(lastReply(CHAT_B), /\/stop/, 'на любой текст — подсказка');
});
