// Логика авторизации: регистрация пациента, вход, данные текущего пользователя.
const bcrypt = require('bcrypt');
const jwt = require('jsonwebtoken');
const { withTransaction } = require('../../config/transaction');
const User = require('./model');
const Patient = require('../patients/model');
const { HttpError } = require('../../middleware/errorHandler');
const env = require('../../config/env');

const BCRYPT_ROUNDS = 10; // 2^10 итераций хеширования: ~70 мс на пароль — медленно для перебора, быстро для входа
const TOKEN_TTL = '8h'; // токен действует одну рабочую смену
const TOKEN_TTL_MS = 8 * 60 * 60 * 1000;

// Хеш-заглушка: если логин не найден, всё равно выполняем bcrypt.compare,
// чтобы по времени ответа нельзя было угадать, существует ли такой логин
const DUMMY_HASH = bcrypt.hashSync('dummy-password', BCRYPT_ROUNDS);

// Защита от NoSQL-инъекции: если в JSON прислать { "login": { "$ne": null } },
// без этой проверки объект попал бы в фильтр запроса как оператор MongoDB
function requireString(value, field) {
  if (typeof value !== 'string' || value.trim() === '') {
    throw new HttpError(400, `Поле «${field}» обязательно и должно быть строкой`);
  }
  return value.trim();
}

function checkPassword(password) {
  if (password.length < 8) throw new HttpError(400, 'Пароль должен быть не короче 8 символов');
}

// Создаёт подписанный JWT. В токене только то, что нужно для проверки доступа —
// никаких персональных данных (токен можно декодировать без секрета)
function signToken(user) {
  return jwt.sign(
    { role: user.role, profileId: user.profileId ? String(user.profileId) : null },
    env.jwtSecret,
    { subject: String(user._id), expiresIn: TOKEN_TTL },
  );
}

// Проверяет токен и возвращает данные пользователя для req.user
function verifyToken(token) {
  try {
    const payload = jwt.verify(token, env.jwtSecret);
    return { id: payload.sub, role: payload.role, profileId: payload.profileId };
  } catch {
    // Истёк срок, подделана подпись или мусор вместо токена — для клиента это одно и то же
    throw new HttpError(401, 'Сессия истекла или недействительна, войдите заново');
  }
}

function publicUser(user) {
  return { id: String(user._id), login: user.login, role: user.role, profileId: user.profileId };
}

// Регистрация пациента. Профиль (patients) и учётная запись (users) создаются
// в ОДНОЙ транзакции: если, например, логин уже занят, профиль пациента тоже не сохранится.
// Без транзакции в базе остался бы «осиротевший» пациент без учётки.
//
// Логин пациента — его ИИН: он уже уникален, пациенту не нужно придумывать отдельный логин
// (как в eGov и банках). Врачи и админ, у которых ИИН в системе нет, входят по обычному логину.
// Поиск при входе идёт по уникальному индексу users.login — для пациента это ИИН.
async function registerPatient(body) {
  const iin = requireString(body.iin, 'ИИН');
  if (!/^\d{12}$/.test(iin)) throw new HttpError(400, 'ИИН должен состоять ровно из 12 цифр');
  const password = requireString(body.password, 'пароль');
  checkPassword(password);
  const fullName = requireString(body.fullName, 'ФИО');
  const login = iin;

  // Профиль с таким ИИН уже может быть: пациент приходил в больницу без регистрации на сайте,
  // или админ удалил его учётку. Привязать учётку к чужой медкарте только по ИИН нельзя —
  // любой, кто знает ИИН, получил бы доступ к медданным. Поэтому — через регистратуру.
  // (Уникальный индекс по iin всё равно остаётся гарантией на случай одновременных запросов)
  if (await Patient.exists({ iin })) {
    throw new HttpError(409, 'Пациент с таким ИИН уже есть в системе. Если вы не можете войти, обратитесь в регистратуру');
  }

  const passwordHash = await bcrypt.hash(password, BCRYPT_ROUNDS);
  const user = await withTransaction(async (session) => {
    // create с опцией session принимает массив документов
    const [patient] = await Patient.create(
      [{ fullName, iin, birthDate: body.birthDate, gender: body.gender, contacts: { phone: body.phone } }],
      { session },
    );
    const [created] = await User.create(
      [{ login, passwordHash, role: 'patient', profileId: patient._id, profileModel: 'Patient' }],
      { session },
    );
    return created;
  });
  return { user: publicUser(user), token: signToken(user) };
}

// body.login — ИИН (пациент) или логин (врач, админ)
async function login(body) {
  const loginValue = requireString(body.login, 'ИИН или логин').toLowerCase();
  const password = requireString(body.password, 'пароль');

  const user = await User.findOne({ login: loginValue });
  const ok = await bcrypt.compare(password, user ? user.passwordHash : DUMMY_HASH);
  // Одинаковое сообщение для «нет такого логина» и «неверный пароль» —
  // чтобы нельзя было перебором узнать, какие логины существуют
  if (!user || !ok) throw new HttpError(401, 'Неверный ИИН/логин или пароль');
  // О блокировке сообщаем только после верного пароля — посторонний не узнает, что учётка существует
  if (user.blocked) throw new HttpError(403, 'Учётная запись заблокирована администратором', 'blocked');

  return { user: publicUser(user), token: signToken(user) };
}

// Данные текущего пользователя вместе с профилем (populate подставляет документ по ссылке)
async function getMe(userId) {
  const user = await User.findById(userId).select('-passwordHash').populate('profileId').lean();
  if (!user) throw new HttpError(401, 'Пользователь не найден, войдите заново');
  const { profileId: profile, ...rest } = user;
  return { ...rest, id: String(user._id), profileId: profile?._id ?? null, profile: profile ?? null };
}

// Смена пароля. Обязательно нужен текущий пароль: иначе любой, кто сел за чужой
// открытый компьютер, мог бы сменить пароль и забрать учётную запись
async function changePassword(userId, body) {
  const currentPassword = requireString(body.currentPassword, 'текущий пароль');
  const newPassword = requireString(body.newPassword, 'новый пароль');
  checkPassword(newPassword);
  if (newPassword === currentPassword) throw new HttpError(400, 'Новый пароль совпадает с текущим');

  const user = await User.findById(userId);
  if (!user) throw new HttpError(401, 'Пользователь не найден, войдите заново');
  if (!(await bcrypt.compare(currentPassword, user.passwordHash))) {
    throw new HttpError(400, 'Текущий пароль указан неверно');
  }
  user.passwordHash = await bcrypt.hash(newPassword, BCRYPT_ROUNDS);
  await user.save();
}

// ---------- Управление учётными записями (админ) ----------
// Админ не может заблокировать или удалить сам себя — иначе можно остаться без единого администратора
function assertNotSelf(admin, userId) {
  if (String(userId) === String(admin.id)) throw new HttpError(400, 'Нельзя заблокировать или удалить собственную учётную запись');
}

async function setBlocked(admin, userId, blocked) {
  if (typeof blocked !== 'boolean') throw new HttpError(400, 'Поле blocked должно быть true или false');
  assertNotSelf(admin, userId);
  const user = await User.findByIdAndUpdate(
    userId,
    { $set: { blocked, blockedAt: blocked ? new Date() : null } },
    { returnDocument: 'after' },
  ).select('-passwordHash').lean();
  if (!user) throw new HttpError(404, 'Пользователь не найден');
  return user;
}

// Удаляется ТОЛЬКО учётная запись (логин и пароль). Профиль пациента или врача, медкарты, приёмы,
// показания и тревоги остаются: медицинскую документацию больница обязана хранить, а удаление
// профиля врача оставило бы «висячие» ссылки doctorId в чужих медкартах.
async function deleteUser(admin, userId) {
  assertNotSelf(admin, userId);
  const user = await User.findByIdAndDelete(userId).select('login role').lean();
  if (!user) throw new HttpError(404, 'Пользователь не найден');
  return user;
}

// Список пользователей для админки (без хешей паролей), с именем из профиля
async function listUsers({ role } = {}) {
  const filter = {};
  if (role !== undefined) {
    if (!User.ROLES.includes(role)) throw new HttpError(400, 'Неизвестная роль');
    filter.role = role;
  }
  const users = await User.find(filter)
    .select('-passwordHash')
    .populate('profileId', 'fullName')
    .sort({ role: 1, login: 1 })
    .lean();
  return users.map(({ profileId: profile, ...u }) => ({ ...u, profileId: profile?._id ?? null, fullName: profile?.fullName ?? null }));
}

module.exports = {
  registerPatient, login, getMe, changePassword, listUsers, setBlocked, deleteUser, verifyToken, requireString, checkPassword, TOKEN_TTL_MS, BCRYPT_ROUNDS,
};
