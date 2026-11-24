// Маршруты тревог: /api/alerts/...
const { Router } = require('express');
const service = require('./service');
const stream = require('./stream');
const Doctor = require('../doctors/model');
const { requireAuth, requireRole } = require('../../middleware/auth');

const router = Router();
router.use(requireAuth, requireRole('doctor', 'admin'));

// Поток событий о тревогах (Server-Sent Events). Браузер подключается через new EventSource(...)
// и держит соединение открытым; при обрыве EventSource переподключается сам
router.get('/stream', async (req, res) => {
  const departmentId = req.user.role === 'doctor'
    ? String((await Doctor.findById(req.user.profileId).select('departmentId').lean())?.departmentId ?? '')
    : null;

  // Заголовки — через writeHead: ровно «text/event-stream», без приписки charset, которую добавил бы res.set.
  // Замечание: быстрые туннели Cloudflare (trycloudflare.com) потоки SSE не пропускают —
  // через них страница сама переходит на частый опрос (см. public/js/doctor.js)
  res.writeHead(200, {
    'Content-Type': 'text/event-stream', // формат SSE
    'Cache-Control': 'no-cache, no-transform', // no-transform — прокси не должен сжимать/копить ответ
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no', // то же для nginx
  });
  res.flushHeaders();
  res.write('retry: 5000\n\n'); // при обрыве браузер переподключится через 5 с
  stream.send({ res }, 'ready', { role: req.user.role }); // страница видит, что поток подключён

  const remove = stream.addClient({ res, role: req.user.role, departmentId });
  req.on('close', remove); // вкладку закрыли — убираем клиента
});

// Непринятые тревоги: врачу — по своему отделению, админу — все
router.get('/active', async (req, res) => {
  res.json({ alerts: await service.listActive(req.user) });
});

// Принять тревогу (только врач — в acknowledgedBy записывается его профиль)
router.patch('/:id/acknowledge', requireRole('doctor'), async (req, res) => {
  res.json({ alert: await service.acknowledge(req.user, req.params.id) });
});

module.exports = router;
