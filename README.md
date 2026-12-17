# AstroCastom: Astro як нативний веб-застосунок

Компоненти пишуться звичайним синтаксисом `.astro`, а компілює й рендерить їх рантайм **на чистому JS прямо в браузері**. Тут немає Node, Vite, збірки чи сервера рендерингу. Сервер тільки віддає статичні файли. Сайт працює як PWA: його можна встановити, він працює офлайн, а сторінки змінюються без перезавантаження.

## Запуск

```bash
node serve.js        # або: python3 serve.py
```

Відкрийте http://localhost:4321. Зміни в `src/` підхоплюються одразу, без перезавантаження сторінки.

Для продакшну підійде будь-який статичний хостинг. Потрібен лише SPA-фолбек: шляхи без розширення мають віддавати `index.html` (`_redirects` на Netlify, `rewrites` на Vercel тощо). Після першого візиту цей фолбек робить і service worker.

## Структура

```
index.html            оболонка застосунку (підключає рантайм)
astro.config.js       конфіг: маршрути, prefetch, переходи, SW
astro/compiler.js     компілятор .astro → JS (працює в браузері)
astro/runtime.js      рендер, роутер, стилі, скрипти, dev-оновлення
sw.js                 service worker (офлайн + SPA-фолбек)
manifest.webmanifest  встановлення як застосунку
src/pages/            сторінки (файлова маршрутизація)
src/layouts/, src/components/, src/styles/, src/data/
```

## Що підтримується

- **Фронтматер.** Звичайний JS з top-level `await`. Працюють `import` для `.astro`, `.js`, `.json`, `.css`, картинок і `?raw`, а також `Astro.props`, `Astro.params`, `Astro.url`, `Astro.slots`, `Astro.redirect()`, `Astro.cookies` та `import.meta.env`.
- **Шаблон.** Вирази `{...}` з розміткою всередині (`items.map(i => <li>{i}</li>)`, `&&`, тернарники), `<Fragment>` / `<>`, атрибути-вирази, шаблонні рядки, `{...spread}`, `{shorthand}`, `class:list`, `set:html`, `set:text`, `style={{...}}`.
- **Компоненти й слоти.** `<slot />`, іменовані слоти `slot="name"` з фолбеком, `<Fragment slot="…">`, `Astro.slots.has/render`.
- **Стилі.** `<style>` діє лише на свій компонент, `:global()`, `is:global`, `is:inline`.
- **Скрипти.** `<script>` виконується один раз (як з ClientRouter в Astro), `<script is:inline>` — щоразу разом зі сторінкою. Події `astro:page-load`, `astro:before-swap`, `astro:after-swap`.
- **Маршрути.** `pages/about.astro` → `/about`, `[slug]`, `[...rest]`, `getStaticPaths()` з `props` і `paginate`, `404.astro`.
- **Навігація.** Перехоплення посилань і GET-форм, prefetch при наведенні, View Transitions, `transition:name`, відновлення скролу, `navigate()` з `astro:transitions/client`.
- **Віртуальні модулі.** `astro:transitions`, `astro:transitions/client`, `astro:assets` (`<Image>`).
- **«Голі» імпорти** (`import x from 'lib'`) задаються через import map в `index.html`.

Динамічні маршрути (`[slug]`) треба перелічити в `astro.config.js → routes`: браузер не вміє читати вміст папок. Статичні сторінки знаходяться й без цього списку.

## Відмінності від Astro

- Рендеринг відбувається в браузері, тож пошуковики бачать HTML тільки після виконання JS.
- Не підтримуються TypeScript (крім `interface`/`type`, які просто вирізаються), `define:vars`, SCSS, Markdown-сторінки, content collections, інтеграції та фреймворкові острівці (`client:*` директиви ігноруються, бо все й так на клієнті).
- POST-форми й API-ендпоінти неможливі без сервера.
