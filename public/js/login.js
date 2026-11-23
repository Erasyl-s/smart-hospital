// Страница входа и регистрации пациента

function showError(text) {
  render('message', text ? h('div', { class: 'message error' }, text) : null);
}

// Данные формы → объект { имя поля: значение }
const formData = (form) => Object.fromEntries(new FormData(form).entries());

async function submit(event, url) {
  event.preventDefault();
  const button = event.target.querySelector('button[type=submit]');
  button.disabled = true;
  showError('');
  try {
    const { user } = await api.post(url, formData(event.target));
    location.href = HOME[user.role]; // каждая роль — на свою страницу
  } catch (err) {
    showError(err.message);
  } finally {
    button.disabled = false;
  }
}

$('login-section').addEventListener('submit', (e) => submit(e, '/api/auth/login'));
$('register-section').addEventListener('submit', (e) => submit(e, '/api/auth/register'));
$('r-birthDate').max = todayISO();
initTabs(() => showError(''));
render('page-tools', displaySettingsButton()); // тема и размер текста доступны и до входа

// Сюда перенаправляет common.js, если учётку заблокировали во время работы
if (new URLSearchParams(location.search).has('blocked')) {
  showError('Ваша учётная запись заблокирована администратором. Обратитесь в регистратуру.');
}

// Уже вошли — сразу на свою страницу
api.get('/api/auth/me')
  .then(({ user }) => { location.href = HOME[user.role]; })
  .catch(() => { /* не вошли — остаёмся на странице входа */ });
