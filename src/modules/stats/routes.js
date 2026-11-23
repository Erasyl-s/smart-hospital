// Маршруты статистики: /api/stats/... — только для администратора
const { Router } = require('express');
const service = require('./service');
const { requireAuth, requireRole } = require('../../middleware/auth');

const router = Router();
router.use(requireAuth, requireRole('admin'));

router.get('/overview', async (req, res) => {
  res.json(await service.overview());
});

// ?days=7
router.get('/doctor-load', async (req, res) => {
  res.json({ doctors: await service.doctorLoad(req.query) });
});

// ?days=30 (без параметра — за всё время)
router.get('/top-diagnoses', async (req, res) => {
  res.json({ diagnoses: await service.topDiagnoses(req.query) });
});

router.get('/bed-occupancy', async (req, res) => {
  res.json(await service.bedOccupancy());
});

router.get('/unacknowledged-alerts', async (req, res) => {
  res.json({ departments: await service.unacknowledgedByDepartment() });
});

// ?hours=24
router.get('/vitals-hourly/:patientId', async (req, res) => {
  res.json(await service.hourlyVitals(req.user, req.params.patientId, req.query));
});

module.exports = router;
