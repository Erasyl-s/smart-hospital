// Маршруты показаний: /api/vitals/...
const { Router } = require('express');
const service = require('./service');
const { requireAuth, requireRole } = require('../../middleware/auth');
const { assertCanViewPatient } = require('../patients/service');

const router = Router();
router.use(requireAuth);

// Ручной ввод показания (врач на обходе). Датчики-симулятор пишут через тот же service.addReading
router.post('/', requireRole('doctor', 'admin'), async (req, res) => {
  const body = req.body ?? {};
  await assertCanViewPatient(req.user, body.patientId);
  const result = await service.addReading({ ...body, ts: undefined }); // время ставит сервер
  res.status(201).json(result);
});

// Пациент смотрит график своих показаний: ?hours=24&bin=15
router.get('/my', requireRole('patient'), async (req, res) => {
  res.json(await service.getSeries(req.user, req.user.profileId, req.query));
});

module.exports = router;
