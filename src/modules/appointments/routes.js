// Маршруты записей на приём: /api/appointments/...
// Все действия — от имени пациента; его profileId берётся из токена, а не из тела запроса,
// поэтому записать или отменить приём за другого человека нельзя.
const { Router } = require('express');
const service = require('./service');
const { requireAuth, requireRole } = require('../../middleware/auth');

const router = Router();
router.use(requireAuth, requireRole('patient'));

router.post('/', async (req, res) => {
  const appointment = await service.createAppointment(req.user.profileId, req.body ?? {});
  res.status(201).json({ appointment });
});

router.get('/my', async (req, res) => {
  res.json(await service.listForPatient(req.user.profileId));
});

router.patch('/:id/cancel', async (req, res) => {
  res.json({ appointment: await service.cancelAppointment(req.user.profileId, req.params.id) });
});

module.exports = router;
