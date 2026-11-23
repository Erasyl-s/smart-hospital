// Маршруты авторизации: /api/auth/...
const { Router } = require('express');
const service = require('./service');
const { requireAuth, requireRole, COOKIE_NAME } = require('../../middleware/auth');
const { isProduction } = require('../../config/env');

const router = Router();

// Настройки cookie с токеном:
// httpOnly — недоступна из JavaScript на странице;
// sameSite 'lax' — браузер не отправит её с запросами, которые инициирует чужой сайт (защита от CSRF);
// secure — только по HTTPS (включаем в продакшене, локально сайт работает по HTTP)
const cookieOptions = {
  httpOnly: true,
  sameSite: 'lax',
  secure: isProduction,
  path: '/',
};

function sendWithCookie(res, status, { user, token }) {
  res.cookie(COOKIE_NAME, token, { ...cookieOptions, maxAge: service.TOKEN_TTL_MS });
  res.status(status).json({ user });
}

// В Express 5 req.body равен undefined, если тело запроса не JSON — подставляем пустой объект
router.post('/register', async (req, res) => {
  sendWithCookie(res, 201, await service.registerPatient(req.body ?? {}));
});

router.post('/login', async (req, res) => {
  sendWithCookie(res, 200, await service.login(req.body ?? {}));
});

router.post('/logout', (req, res) => {
  // Удаляем cookie с теми же параметрами, с которыми она ставилась
  res.clearCookie(COOKIE_NAME, cookieOptions);
  res.json({ ok: true });
});

router.get('/me', requireAuth, async (req, res) => {
  res.json({ user: await service.getMe(req.user.id) });
});

// Смена своего пароля — любая роль. Тело: { currentPassword, newPassword }
router.patch('/password', requireAuth, async (req, res) => {
  await service.changePassword(req.user.id, req.body ?? {});
  res.json({ ok: true });
});

// Список пользователей — только админ. ?role=doctor
router.get('/users', requireAuth, requireRole('admin'), async (req, res) => {
  res.json({ users: await service.listUsers(req.query) });
});

// Заблокировать / разблокировать: { blocked: true | false }
router.patch('/users/:id/block', requireAuth, requireRole('admin'), async (req, res) => {
  res.json({ user: await service.setBlocked(req.user, req.params.id, req.body?.blocked) });
});

// Удалить учётную запись (медицинские данные остаются)
router.delete('/users/:id', requireAuth, requireRole('admin'), async (req, res) => {
  res.json({ deleted: await service.deleteUser(req.user, req.params.id) });
});

module.exports = router;
