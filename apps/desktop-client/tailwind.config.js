/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{js,jsx}'],
  theme: {
    extend: {
      colors: {
        aeres: {
          bg: 'color-mix(in srgb, var(--aeres-bg) calc(<alpha-value> * 100%), transparent)',
          surface: 'color-mix(in srgb, var(--aeres-surface) calc(<alpha-value> * 100%), transparent)',
          sidebar: 'var(--aeres-bg)',
          activitybar: 'var(--aeres-bg)',
          titlebar: 'var(--aeres-bg)',
          border: 'color-mix(in srgb, var(--aeres-border) calc(<alpha-value> * 100%), transparent)',
          violet: 'color-mix(in srgb, var(--aeres-violet) calc(<alpha-value> * 100%), transparent)',
          text: 'color-mix(in srgb, var(--aeres-text) calc(<alpha-value> * 100%), transparent)',
          muted: 'color-mix(in srgb, var(--aeres-muted) calc(<alpha-value> * 100%), transparent)',
          raised: 'color-mix(in srgb, var(--aeres-raised) calc(<alpha-value> * 100%), transparent)',
          strong: 'color-mix(in srgb, var(--aeres-border-strong) calc(<alpha-value> * 100%), transparent)',
          pink: 'color-mix(in srgb, var(--aeres-pink) calc(<alpha-value> * 100%), transparent)',
          accent: 'color-mix(in srgb, var(--aeres-accent-text) calc(<alpha-value> * 100%), transparent)',
          soft: 'var(--aeres-accent-soft)',
          ink: 'var(--aeres-ink)',
        },
      },
      borderRadius: {
        'sm': '2px',
        'md': '4px',
      },
      fontFamily: {
        sans: ['Quicksand', 'Fredoka', 'system-ui', 'sans-serif'],
        display: ['Fredoka', 'Quicksand', 'system-ui', 'sans-serif'],
        mono: ['JetBrains Mono', 'monospace'],
      },
    },
  },
  plugins: [
    require('@tailwindcss/typography'),
  ],
}
