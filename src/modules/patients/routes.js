// Маршруты пациентов: /api/patients/...
const { Router } = require('express');
const service = require('./service');
const records = require('../records/service');
const vitals = require('../vitals/service');
const alerts = require('../alerts/service');
const { requireAuth, requireRole } = require('../../middleware/auth');

const router = Router();
router.use(requireAuth);

// Пациент редактирует свой профиль (ФИО и контакты). id берётся из токена — чужой профиль не изменить
router.patch('/me', requireRole('patient'), async (req, res) => {
  res.json({ patient: await service.updateOwnProfile(req.user.profileId, req.body ?? {}) });
});

// Карточка пациента: врач — только своих пациентов, админ — всех (проверка в patients/service.js)
const staff = requireRole('doctor', 'admin');

router.get('/:id', staff, async (req, res) => {
  res.json({ patient: await service.getPatient(req.user, req.params.id) });
});

router.get('/:id/records', staff, async (req, res) => {
  res.json({ records: await records.listForPatient(req.user, req.params.id) });
});

// График показаний: ?hours=24&bin=15
router.get('/:id/vitals', staff, async (req, res) => {
  res.json(await vitals.getSeries(req.user, req.params.id, req.query));
});

router.get('/:id/alerts', staff, async (req, res) => {
  res.json({ alerts: await alerts.listForPatient(req.user, req.params.id) });
});

module.exports = router;
