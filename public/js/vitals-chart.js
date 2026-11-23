// Блок показаний: плитки «сейчас» + график Chart.js.
// Используется на страницах пациента, врача и админа (график по часам).

const chartInstances = new Map(); // ключ → экземпляр Chart, чтобы удалять старый график перед новым

function drawChart(key, canvas, config) {
  chartInstances.get(key)?.destroy();
  const chart = new Chart(canvas, config);
  chartInstances.set(key, chart);
  return chart;
}

// Значение CSS-переменной текущей темы, например cssVar('--accent')
const cssVar = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();

// Подписи осей, сетка и размер шрифта графиков следуют теме и ползунку размера текста.
// Меняем общие настройки Chart.js и перерисовываем уже построенные графики
function applyChartTheme() {
  Chart.defaults.color = cssVar('--muted');
  Chart.defaults.borderColor = cssVar('--chart-grid');
  Chart.defaults.font.size = Math.round((12 * uiSettings.get().scale) / 100);
  for (const chart of chartInstances.values()) chart.update('none');
}
applyChartTheme();
uiSettings.onChange(applyChartTheme);

function vitalTile(label, value, unit, out) {
  return h('div', { class: `vital-tile${out ? ' out' : ''}` },
    h('div', { class: 'label' }, label),
    h('div', { class: 'value' }, value ?? '—', value != null ? h('span', { class: 'small muted' }, ` ${unit}`) : null));
}

// data — ответ API getSeries: { hours, binMinutes, points, latest }; norms — vitalNorms пациента
function renderVitals(container, data, norms, key = 'vitals') {
  const { latest, points } = data;
  const n = norms || { pulse: [60, 90], temp: [36, 37.2], spo2Min: 95 };
  const outside = (v, [lo, hi]) => v != null && (v < lo || v > hi);

  const tiles = h('div', { class: 'vitals-now' },
    vitalTile('Пульс', latest?.pulse, 'уд/мин', outside(latest?.pulse, n.pulse)),
    vitalTile('Температура', latest?.temp, '°C', outside(latest?.temp, n.temp)),
    vitalTile('SpO₂', latest?.spo2, '%', latest?.spo2 != null && latest.spo2 < n.spo2Min),
    vitalTile('Давление', latest?.bpSys != null ? `${latest.bpSys}/${latest.bpDia}` : null, 'мм рт. ст.', false));

  const caption = h('p', { class: 'small muted' },
    latest ? `Последнее измерение: ${fmt.dateTime(latest.ts)}. ` : '',
    `На графике — средние значения за каждые ${data.binMinutes} мин.`);

  if (!points.length) {
    render(container, tiles, caption, empty('Нет показаний за выбранный период'));
    return;
  }

  const canvas = h('canvas');
  render(container, tiles, h('div', { class: 'chart-box' }, canvas), caption);

  const labels = points.map((p) => (data.hours > 24 ? `${fmt.date(p.ts).slice(0, 5)} ${fmt.time(p.ts)}` : fmt.time(p.ts)));
  const line = (label, field, color, axis) => ({
    label, data: points.map((p) => p[field]), borderColor: color, backgroundColor: color,
    yAxisID: axis, borderWidth: 2, pointRadius: 0, tension: 0.3, spanGaps: true,
  });
  const normLine = (label, value) => ({
    label, data: points.map(() => value), borderColor: 'rgba(220, 38, 38, 0.35)',
    borderDash: [6, 4], borderWidth: 1, pointRadius: 0, yAxisID: 'y',
  });

  drawChart(key, canvas, {
    type: 'line',
    data: {
      labels,
      datasets: [
        line('Пульс, уд/мин', 'pulse', '#dc2626', 'y'),
        line('SpO₂, %', 'spo2', '#2563eb', 'y'),
        line('Температура, °C', 'temp', '#d97706', 'y1'),
        normLine('Норма пульса (мин)', n.pulse[0]),
        normLine('Норма пульса (макс)', n.pulse[1]),
      ],
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      animation: false,
      interaction: { mode: 'index', intersect: false },
      plugins: {
        legend: { labels: { filter: (item) => !item.text.startsWith('Норма'), boxWidth: 12 } },
      },
      scales: {
        x: { ticks: { maxTicksLimit: 10 } },
        y: { title: { display: true, text: 'Пульс / SpO₂' } },
        y1: { position: 'right', title: { display: true, text: '°C' }, grid: { drawOnChartArea: false }, suggestedMin: 35.5, suggestedMax: 39 },
      },
    },
  });
}

// Выбор периода графика: <select> с часами
function hoursSelect(onChange, selected = 24) {
  return h('select', { style: 'width:auto', onchange: (e) => onChange(Number(e.target.value)) },
    [6, 24, 72].map((hours) => h('option', { value: hours, selected: hours === selected }, `${hours} ч`)));
}
