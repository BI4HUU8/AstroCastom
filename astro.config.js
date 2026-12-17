/**
 * Конфіг AstroCastom. Звичайний ES-модуль, читає його браузер.
 */
export default {
  // Адреса сайту (Astro.site)
  site: 'https://example.com',

  // Тека з сорсами (pages, layouts, components)
  srcDir: 'src',

  // Маршрути з src/pages. Статичні сторінки знаходяться й без цього списку
  // (/about → pages/about.astro або pages/about/index.astro),
  // а динамічні ([slug], [...rest]) треба перелічити тут.
  routes: ['index', 'about', 'blog/index', 'blog/[slug]'],

  // Попереднє завантаження сторінок при наведенні на посилання
  prefetch: true,

  // Анімовані переходи між сторінками (View Transitions API)
  viewTransitions: true,

  // Офлайн-режим і встановлення як застосунку
  serviceWorker: true,

  // Змінні для import.meta.env
  env: {
    PUBLIC_APP_NAME: 'AstroCastom',
  },
};
