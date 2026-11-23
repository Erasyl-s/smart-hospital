// Работа с расписанием врача: какие слоты есть в конкретный день и попадает ли время в расписание.
// Расписание — массив { weekday, from: 'ЧЧ:ММ', to: 'ЧЧ:ММ', slotMinutes }.
// Используется в API записи на приём и в seed.js.

const MINUTE = 60 * 1000;

// 'ЧЧ:ММ' → минуты от начала суток
function toMinutes(hhmm) {
  const [h, m] = hhmm.split(':').map(Number);
  return h * 60 + m;
}

// 'ГГГГ-ММ-ДД' → полночь этого дня по местному времени больницы; null при неверном формате
function parseLocalDate(str) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(str));
  if (!match) return null;
  const [, y, m, d] = match.map(Number);
  const date = new Date(y, m - 1, d);
  // new Date(2026, 1, 31) молча превратится в 3 марта — такие даты отклоняем
  return date.getMonth() === m - 1 && date.getDate() === d ? date : null;
}

// Все слоты врача в день day (day — полночь нужного дня)
function slotsForDay(schedule, day) {
  const slots = [];
  for (const item of schedule) {
    if (item.weekday !== day.getDay()) continue;
    const end = toMinutes(item.to);
    for (let m = toMinutes(item.from); m + item.slotMinutes <= end; m += item.slotMinutes) {
      slots.push(new Date(day.getFullYear(), day.getMonth(), day.getDate(), 0, m));
    }
  }
  return slots.sort((a, b) => a - b);
}

// Попадает ли момент date точно на начало одного из слотов расписания
function isScheduledSlot(schedule, date) {
  if (date.getSeconds() !== 0 || date.getMilliseconds() !== 0) return false;
  const minutes = date.getHours() * 60 + date.getMinutes();
  return schedule.some((item) => {
    const from = toMinutes(item.from);
    return item.weekday === date.getDay()
      && minutes >= from
      && minutes + item.slotMinutes <= toMinutes(item.to)
      && (minutes - from) % item.slotMinutes === 0; // начало слота, а не середина
  });
}

module.exports = { MINUTE, toMinutes, parseLocalDate, slotsForDay, isScheduledSlot };
