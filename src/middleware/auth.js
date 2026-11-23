// Middleware проверки доступа.
// Использование в маршрутах:
//   router.get('/today', requireAuth, requireRole('doctor'), handler)
const { verifyToken } = require('../modules/auth/service');
const User = require('../modules/auth/model');
const { HttpError } = require('./errorHandler');

const COOKIE_NAME = 'token';

// Пропускает только вошедших пользователей. Токен берётся из httpOnly cookie:
// JavaScript на странице не может её прочитать, поэтому XSS-скрипт не украдёт токен.
//
// Кроме подписи токена проверяем саму учётную запись в БД: если админ её заблокировал или удалил,
// доступ пропадает сразу, а не через 8 часов, когда истечёт токен. Это один запрос по _id
// (индекс есть всегда) с выборкой одного поля — на скорость практически не влияет.
// Результат кладём в req.user = { id, role, profileId }
async function requireAuth(req, res, next) {
  const token = req.cookies?.[COOKIE_NAME];
  if (!token) throw new HttpError(401, 'Требуется вход в систему');
  const user = verifyToken(token);

  const account = await User.findById(user.id).select('blocked').lean();
  if (!account) throw new HttpError(401, 'Учётная запись удалена, войдите заново');
  if (account.blocked) throw new HttpError(403, 'Учётная запись заблокирована администратором', 'blocked');

  req.user = user;
  next();
}

// Пропускает только указанные роли. Ставится ПОСЛЕ requireAuth.
// 401 — «мы не знаем, кто вы», 403 — «знаем, но вам сюда нельзя»
function requireRole(...roles) {
  return (req, res, next) => {
    if (!req.user) throw new HttpError(401, 'Требуется вход в систему');
    if (!roles.includes(req.user.role)) throw new HttpError(403, 'Недостаточно прав для этого действия');
    next();
  };
}

module.exports = { requireAuth, requireRole, COOKIE_NAME };
