// Маршруты врачей: /api/doctors/...
const { Router } = require('express');
const service = require('./service');
const { requireAuth, requireRole } = require('../../middleware/auth');

const router = Router();
router.use(requireAuth); // все маршруты врачей — только для вошедших

// Справочные маршруты для записи на приём (доступны любой роли)
router.get('/specialties', async (req, res) => {
  res.json({ specialties: await service.listSpecialties() });
});

router.get('/', async (req, res) => {
  res.json({ doctors: await service.listDoctors({ specialty: req.query.specialty }) });
});

// Добавление врача — только админ
router.post('/', requireRole('admin'), async (req, res) => {
  res.status(201).json({ doctor: await service.createDoctor(req.body ?? {}) });
});

router.get('/:id/slots', async (req, res) => {
  res.json({ slots: await service.getFreeSlots(req.params.id, req.query.date) });
});

// Рабочие маршруты самого врача. profileId берём из токена — врач видит только свои данные
router.get('/me/today', requireRole('doctor'), async (req, res) => {
  res.json({ appointments: await service.getTodayAppointments(req.user.profileId) });
});

router.get('/me/patients', requireRole('doctor'), async (req, res) => {
  res.json({ patients: await service.getMyPatients(req.user.profileId) });
});

// Врач меняет своё ФИО
router.patch('/me', requireRole('doctor'), async (req, res) => {
  res.json({ doctor: await service.updateOwnProfile(req.user.profileId, req.body ?? {}) });
});

module.exports = router;
