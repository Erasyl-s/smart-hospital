// Маршруты отделений: /api/departments — для админ-панели
const { Router } = require('express');
const service = require('./service');
const { requireAuth, requireRole } = require('../../middleware/auth');

const router = Router();
router.use(requireAuth, requireRole('admin'));

router.get('/', async (req, res) => {
  res.json({ departments: await service.listWithBeds() });
});

module.exports = router;
