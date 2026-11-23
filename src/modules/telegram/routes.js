// Маршруты привязки Telegram: /api/telegram/... — только для врачей
const { Router } = require('express');
const service = require('./service');
const { requireAuth, requireRole } = require('../../middleware/auth');

const router = Router();
router.use(requireAuth, requireRole('doctor'));

// { botAvailable, linked, linkedAt }
router.get('/status', async (req, res) => {
  res.json(await service.getStatus(req.user.id));
});

// Создать одноразовую ссылку t.me/<бот>?start=<код> (действует 10 минут)
router.post('/link', async (req, res) => {
  res.status(201).json(await service.createLinkCode(req.user.id));
});

router.delete('/link', async (req, res) => {
  await service.unlink({ _id: req.user.id });
  res.json({ ok: true });
});

module.exports = router;
