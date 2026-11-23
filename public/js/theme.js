// Настройки отображения: тёмная тема, размер текста, высокий контраст (версия для слабовидящих).
//
// Подключается в <head> каждой страницы ОБЫЧНЫМ (не отложенным) скриптом — так настройки
// применяются до того, как браузер нарисует страницу, и светлая версия не «мигает» перед тёмной.
//
// Настройки хранятся в localStorage — это предпочтение конкретного устройства, а не данные
// пользователя, поэтому в базу их не пишем. Если хранилище недоступно (приватный режим) —
// просто работаем с настройками по умолчанию.
(function () {
  const KEY = 'smart-hospital-ui';
  const DEFAULTS = { theme: 'system', scale: 100, contrast: false }; // theme: system | light | dark
  const darkQuery = window.matchMedia('(prefers-color-scheme: dark)');
  const listeners = [];

  function load() {
    try {
      const saved = JSON.parse(localStorage.getItem(KEY) || '{}');
      return { ...DEFAULTS, ...saved };
    } catch {
      return { ...DEFAULTS };
    }
  }

  function save() {
    try {
      localStorage.setItem(KEY, JSON.stringify(settings));
    } catch {
      // хранилище недоступно — настройка действует до перезагрузки страницы
    }
  }

  let settings = load();

  // «Как в системе» → смотрим настройку macOS / Windows / телефона
  const resolvedTheme = () => (settings.theme === 'system' ? (darkQuery.matches ? 'dark' : 'light') : settings.theme);

  function apply() {
    const root = document.documentElement;
    root.dataset.theme = resolvedTheme();
    root.dataset.contrast = settings.contrast ? 'on' : 'off';
    // Все размеры шрифтов в CSS заданы в rem (доля от шрифта <html>),
    // поэтому изменение одного значения пропорционально увеличивает весь текст
    const scale = Math.min(150, Math.max(100, Number(settings.scale) || 100));
    root.style.fontSize = `${scale}%`;
    listeners.forEach((fn) => fn());
  }

  // Пользователь сменил тему в системе, пока страница открыта
  darkQuery.addEventListener('change', () => {
    if (settings.theme === 'system') apply();
  });

  window.uiSettings = {
    get: () => ({ ...settings, resolvedTheme: resolvedTheme() }),
    set(patch) {
      settings = { ...settings, ...patch };
      save();
      apply();
    },
    reset() {
      settings = { ...DEFAULTS };
      save();
      apply();
    },
    onChange(fn) {
      listeners.push(fn);
    },
  };

  apply();
})();
