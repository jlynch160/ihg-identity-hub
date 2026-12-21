const v = (name) => `rgb(var(--${name}) / <alpha-value>)`;

/** @type {import('tailwindcss').Config} */
export default {
  content: ['./web/index.html', './web/src/**/*.{ts,tsx}'],
  darkMode: 'class',
  theme: {
    extend: {
      colors: {
        page: v('page'),
        surface: v('surface'),
        sunken: v('sunken'),
        ink: v('ink'),
        muted: v('muted'),
        line: v('line'),
        brand: v('brand'),
        'on-brand': v('on-brand'),
        gold: v('gold'),
        'gold-text': v('gold-text'),
        ok: v('ok'),
        warn: v('warn'),
        danger: v('danger'),
        navy: { 950: '#07142a', 900: '#0b1d3a', 800: '#12294d', 700: '#1c3a66' },
      },
      fontFamily: {
        display: ['"Iowan Old Style"', '"Palatino Linotype"', 'Palatino', 'Georgia', 'serif'],
        sans: ['"Segoe UI Variable Text"', '"Segoe UI"', 'system-ui', '-apple-system', 'Roboto', 'Helvetica', 'Arial', 'sans-serif'],
      },
      boxShadow: {
        card: '0 1px 2px rgb(11 29 58 / 0.05), 0 6px 20px -12px rgb(11 29 58 / 0.18)',
        lift: '0 2px 4px rgb(11 29 58 / 0.06), 0 14px 32px -16px rgb(11 29 58 / 0.28)',
      },
      borderRadius: { xl2: '1.25rem' },
    },
  },
  plugins: [],
};
