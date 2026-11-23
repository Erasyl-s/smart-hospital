// Настройка Express-приложения: middleware, маршруты, обработка ошибок.
// Сервер здесь не запускается — это делает server.js. Так app можно использовать в тестах.
const path = require('node:path');
const express = require('express');
const cookieParser = require('cookie-parser');
const mongoose = require('mongoose');
const { notFound, errorHandler } = require('./middleware/errorHandler');
const authRoutes = require('./modules/auth/routes');
const doctorRoutes = require('./modules/doctors/routes');
const appointmentRoutes = require('./modules/appointments/routes');
const recordRoutes = require('./modules/records/routes');
const patientRoutes = require('./modules/patients/routes');
const vitalRoutes = require('./modules/vitals/routes');
const alertRoutes = require('./modules/alerts/routes');
const statsRoutes = require('./modules/stats/routes');
const departmentRoutes = require('./modules/departments/routes');
const telegramRoutes = require('./modules/telegram/routes');

const app = express();

// Приложение может работать за прокси (например, Cloudflare Tunnel): доверяем одному прокси,
// чтобы Express правильно определял протокол (https) и IP клиента из заголовков X-Forwarded-*
app.set('trust proxy', 1);

app.use(express.json({ limit: '100kb' }));
app.use(cookieParser());
// Страницы фронтенда: /login → public/login.html, /patient → public/patient.html и т.д.
// (extensions: ['html'] позволяет не писать .html в адресе)
app.use(express.static(path.join(__dirname, '..', 'public'), { extensions: ['html'], index: false }));
app.get('/', (req, res) => res.redirect('/login'));
// Chart.js раздаём из node_modules (установлен через npm), а не с CDN —
// графики работают и без интернета, например на защите проекта
app.get('/vendor/chart.umd.min.js', (req, res) => {
  res.sendFile(path.join(__dirname, '..', 'node_modules', 'chart.js', 'dist', 'chart.umd.min.js'));
});

// Проверка работоспособности: жив ли сервер и подключена ли БД
app.get('/api/health', (req, res) => {
  // readyState 1 = подключено
  const dbConnected = mongoose.connection.readyState === 1;
  res.json({ status: 'ok', db: dbConnected ? 'connected' : 'disconnected' });
});

// Маршруты модулей
app.use('/api/auth', authRoutes);
app.use('/api/doctors', doctorRoutes);
app.use('/api/appointments', appointmentRoutes);
app.use('/api/records', recordRoutes);
app.use('/api/patients', patientRoutes);
app.use('/api/vitals', vitalRoutes);
app.use('/api/alerts', alertRoutes);
app.use('/api/stats', statsRoutes);
app.use('/api/departments', departmentRoutes);
app.use('/api/telegram', telegramRoutes);

app.use('/api', notFound);
app.use(errorHandler);

module.exports = app;
