// Общие помощники для тестов: запуск сервера на свободном порту и HTTP-клиент.

// Запускает express-приложение на случайном свободном порту
function startServer(app) {
  const server = app.listen(0);
  return { server, baseUrl: `http://127.0.0.1:${server.address().port}` };
}

// Создаёт клиента: request('POST', '/api/...', { body, cookie }) → { status, body, cookie, setCookie }
function createClient(getBaseUrl) {
  return async function request(method, path, { body, cookie } = {}) {
    const res = await fetch(getBaseUrl() + path, {
      method,
      headers: { 'Content-Type': 'application/json', ...(cookie && { Cookie: cookie }) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const setCookie = res.headers.get('set-cookie');
    return {
      status: res.status,
      body: await res.json(),
      setCookie,
      cookie: setCookie ? setCookie.split(';')[0] : null, // «token=...»
    };
  };
}

const randomIin = () => String(Math.floor(Math.random() * 1e12)).padStart(12, '0');

module.exports = { startServer, createClient, randomIin };
