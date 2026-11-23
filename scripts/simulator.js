// Симулятор датчиков у коек госпитализированных пациентов.
// Раз в N секунд создаёт показание для каждого пациента с койкой (bed не null).
// Пишет через тот же сервис, что и API (vitals/service.addReading), поэтому тревоги
// создаются по той же логике, что и при ручном вводе.
//
// Запуск:  npm run simulator               — раз в 5 секунд
//          npm run simulator -- --interval=2 --anomaly=0.1
// Остановка: Ctrl+C

const { connectDB, disconnectDB } = require('../src/config/db');
const { Patient } = require('../src/models');
const vitals = require('../src/modules/vitals/service');

// ---------- Параметры командной строки ----------
function arg(name, fallback) {
  const found = process.argv.find((a) => a.startsWith(`--${name}=`));
  return found ? Number(found.split('=')[1]) : fallback;
}
const INTERVAL_SEC = arg('interval', 5);
const ANOMALY_CHANCE = arg('anomaly', 0.03); // ~3% показаний — аномалия
if (!(INTERVAL_SEC >= 1) || !(ANOMALY_CHANCE >= 0 && ANOMALY_CHANCE <= 1)) {
  console.error('Параметры: --interval=секунды (не меньше 1), --anomaly=доля от 0 до 1');
  process.exit(1);
}

const rand = (min, max) => min + Math.random() * (max - min);
const clamp = (x, min, max) => Math.min(max, Math.max(min, x));
const round = (x, digits = 0) => Number(x.toFixed(digits));

// Состояние «датчика» каждого пациента: значения меняются плавно (случайное блуждание),
// а не прыгают случайно на каждом шаге — так график похож на настоящий монитор
const state = new Map();

function normalReading(patient) {
  const n = patient.vitalNorms;
  const center = {
    pulse: (n.pulse[0] + n.pulse[1]) / 2,
    temp: (n.temp[0] + n.temp[1]) / 2,
    spo2: (Math.max(n.spo2Min, 94) + 100) / 2,
    bpSys: 120,
    bpDia: 78,
  };
  const prev = state.get(String(patient._id)) ?? center;
  // Шаг блуждания + слабое притяжение к центру нормы (чтобы значения не «уплывали»)
  const next = {
    pulse: clamp(prev.pulse + rand(-2, 2) + (center.pulse - prev.pulse) * 0.1, n.pulse[0] + 2, n.pulse[1] - 2),
    temp: clamp(prev.temp + rand(-0.05, 0.05) + (center.temp - prev.temp) * 0.1, n.temp[0] + 0.1, n.temp[1] - 0.1),
    spo2: clamp(prev.spo2 + rand(-0.6, 0.6), n.spo2Min + 1, 99),
    bpSys: clamp(prev.bpSys + rand(-2, 2) + (center.bpSys - prev.bpSys) * 0.1, 105, 135),
    bpDia: clamp(prev.bpDia + rand(-1.5, 1.5) + (center.bpDia - prev.bpDia) * 0.1, 65, 88),
  };
  state.set(String(patient._id), next);
  return {
    pulse: round(next.pulse),
    temp: round(next.temp, 1),
    spo2: round(next.spo2),
    bpSys: round(next.bpSys),
    bpDia: round(next.bpDia),
  };
}

// Аномалия: один показатель выходит за норму — чуть (warning) или сильно (critical)
function withAnomaly(reading, norms) {
  const severe = Math.random() < 0.35;
  const kind = ['pulse_high', 'pulse_low', 'temp_high', 'spo2_low'][Math.floor(Math.random() * 4)];
  const [pLow, pHigh] = norms.pulse;
  switch (kind) {
    case 'pulse_high': reading.pulse = round(pHigh * (severe ? rand(1.12, 1.4) : rand(1.02, 1.08))); break;
    case 'pulse_low': reading.pulse = round(pLow * (severe ? rand(0.7, 0.88) : rand(0.92, 0.98))); break;
    case 'temp_high': reading.temp = round(norms.temp[1] + (severe ? rand(1.2, 2.2) : rand(0.2, 0.9)), 1); break;
    case 'spo2_low': reading.spo2 = severe ? round(rand(84, 89)) : Math.max(90, norms.spo2Min - round(rand(1, 3))); break;
    default:
  }
  return reading;
}

const time = () => new Date().toLocaleTimeString('ru-RU');
let timer = null;
let busy = false; // не запускать новый цикл, пока не закончился предыдущий (если БД медленная)

async function tick() {
  if (busy) return;
  busy = true;
  try {
    // Список госпитализированных перечитываем каждый раз: пациента могли выписать или положить
    const patients = await Patient.find({ bed: { $ne: null } }).select('fullName bed vitalNorms').lean();
    let anomalies = 0;
    const newAlerts = [];

    await Promise.all(patients.map(async (patient) => {
      let reading = normalReading(patient);
      if (Math.random() < ANOMALY_CHANCE) {
        reading = withAnomaly(reading, patient.vitalNorms);
        anomalies++;
      }
      const deviceId = `MON-${String(patient._id).slice(-6).toUpperCase()}`;
      const result = await vitals.addReading({ patient, deviceId, ...reading });
      for (const a of result.alerts) newAlerts.push(`${a.level === 'critical' ? '‼' : '!'} ${patient.fullName}: ${a.type} = ${a.value}`);
    }));

    console.log(`[${time()}] показаний: ${patients.length}, аномалий: ${anomalies}, новых тревог: ${newAlerts.length}`);
    for (const line of newAlerts) console.log(`    ${line}`);
  } catch (err) {
    console.error(`[${time()}] Ошибка: ${err.message}`);
  } finally {
    busy = false;
  }
}

async function stop() {
  clearInterval(timer);
  console.log('\nСимулятор остановлен');
  await disconnectDB();
  process.exit(0);
}

(async () => {
  await connectDB();
  console.log(`Симулятор датчиков: каждые ${INTERVAL_SEC} с, аномалии ~${Math.round(ANOMALY_CHANCE * 100)}%. Остановка — Ctrl+C`);
  await tick();
  timer = setInterval(tick, INTERVAL_SEC * 1000);
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
})().catch(async (err) => {
  console.error('Не удалось запустить симулятор:', err.message);
  await disconnectDB();
  process.exit(1);
});
