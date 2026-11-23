// Маршруты медкарты: /api/records/...
const { Router } = require('express');
const service = require('./service');
const { requireAuth, requireRole } = require('../../middleware/auth');

const router = Router();
router.use(requireAuth);

// Врач создаёт запись о визите
router.post('/', requireRole('doctor'), async (req, res) => {
  const record = await service.createRecord(req.user, req.body ?? {});
  res.status(201).json({ record });
});

// Пациент смотрит свою медкарту
router.get('/my', requireRole('patient'), async (req, res) => {
  res.json({ records: await service.listForPatient(req.user, req.user.profileId) });
});

module.exports = router;
