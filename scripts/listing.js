// Собирает исходный текст программы в один файл listing.txt — для заявки на регистрацию
// авторского права (Казпатент): удобно распечатать или приложить как один документ.
// Запуск: npm run listing            — код программы (src, scripts, public)
//         npm run listing -- --tests — плюс автотесты
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const DIRS = ['src', 'scripts', 'public', ...(process.argv.includes('--tests') ? ['tests'] : [])];
const EXTENSIONS = new Set(['.js', '.html', '.css']);
const OUTPUT = path.join(ROOT, 'listing.txt');

// Рекурсивно собирает файлы каталога в алфавитном порядке
function collect(dir) {
  return fs.readdirSync(dir, { withFileTypes: true })
    .sort((a, b) => a.name.localeCompare(b.name))
    .flatMap((entry) => {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) return collect(full);
      return EXTENSIONS.has(path.extname(entry.name)) ? [full] : [];
    });
}

const files = DIRS.flatMap((d) => collect(path.join(ROOT, d)));
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));

let totalLines = 0;
const parts = files.map((file) => {
  const text = fs.readFileSync(file, 'utf8').replace(/\s+$/, '');
  const lines = text.split('\n').length;
  totalLines += lines;
  const rel = path.relative(ROOT, file);
  return `${'='.repeat(80)}\nФайл: ${rel} (${lines} строк)\n${'='.repeat(80)}\n${text}\n`;
});

const header = [
  `Исходный текст программы «Smart Hospital» (${pkg.description})`,
  `Версия: ${pkg.version}`,
  `Дата формирования: ${new Date().toLocaleDateString('ru-RU')}`,
  `Файлов: ${files.length}, строк: ${totalLines}`,
  '',
  'Состав:',
  ...files.map((f) => `  ${path.relative(ROOT, f)}`),
  '',
].join('\n');

fs.writeFileSync(OUTPUT, `${header}\n${parts.join('\n')}`);
console.log(`Готово: listing.txt — ${files.length} файлов, ${totalLines} строк`);
