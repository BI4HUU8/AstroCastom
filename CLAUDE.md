# CLAUDE.md — схема проєкту AstroCastom

Безбілдовий веб-застосунок: `.astro` компілюється й рендериться в браузері на чистому JS (без Node/Vite). Окрема **адмінка** (`admin.html`, один файл) керує сайтом-магазином і експортує готовий статичний сайт в `exports/`. Мова інтерфейсу й коментарів — українська. Повний опис — у `README.md`, відомі прогалини адмінки — в `AUDIT-ADMIN.md`.

## Дві паралельні частини (не плутати)

1. **Astro-рантайм** — `index.html`, `astro/` (compiler.js, runtime.js), `src/` (pages, layouts, components, data), `sw.js`, `manifest.webmanifest`, `astro.config.js`. Не керується адмінкою.
2. **Адмінка + експорт** — `admin.html`, `base.json`, `components.json`, `compon.js`, `media/`, `exports/`. Це і є основний продукт.

## Файли

| Файл | Що це |
|---|---|
| `admin.html` (~470 КБ) | Уся адмінка: сховища (сервер / папка / GitHub), редактори, експорт, SEO/AEO/GEO, медіа. Без залежностей. |
| `base.json` | Дані сайту: `site`, `collections` (схема полів pages/products/product_categories), `blockTypes`, `pages`, `products`, `categories`, `menus`, `media`, `theme`, `revisions`. Тексти сторінок — у `pages[].blocks[].values`. |
| `components.json` | HTML-шаблони блоків і їхні стилі (токени, шари, медіазапити). |
| `compon.js` | Скрипт редактора компонентів. |
| `media/` | Картинки (WebP-копії 3000/800/300). Наявні файли не перезаписуються. |
| `exports/` | Згенерований статичний сайт (НЕ редагувати вручну — перезаписується експортом). |
| `serve.py` / `serve.js` | Локальний сервер + API `/__admin/` для запису файлів. Запуск: `python3 serve.py` або `node serve.js`, порт 4321. |
| `free cloudeflare.md` | Правила для Cloudflare Free tier (ліміти Workers/KV/D1/R2). Прочитати перед будь-якою роботою з деплоєм/Workers. |

## Правила роботи з `admin.html`

- Поля форм товару беруться зі схеми `base.json → collections[].fields`; `FIELD_KEY` у `admin.html` зіставляє слаги схеми з ключами товару (`price_uah → price`, `compare_at_uah → compareAt`).
- Адмінка пише чернетку в `localStorage`; «Зберегти» (Ctrl+S) — у сховище. Токен GitHub лише в `localStorage`, ніколи в `base.json`/експорт.
- Після змін в адмінці перевіряй у браузері (`python3 serve.py` → http://localhost:4321/admin.html), у консолі не має бути помилок.
- Не додавай у `admin.html` сторонні скрипти (бачать токен GitHub).
- `exports/` перегенеровується кнопкою «Експорт» — після змін шаблонів не забудь це згадати користувачу.

## Обмеження

- Тип вмісту «Статті/Блог» немає: є лише Сторінки (блоки), Товари, Категорії. Блог у `src/data/posts.json` адмінкою не керується.
- Cloudflare Free: статика безкоштовна; Worker ≤ 10 мс CPU, 100k запитів/добу.
