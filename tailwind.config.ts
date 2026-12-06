import type { Config } from "tailwindcss";

const cssColor = (varName: string) =>
  `color-mix(in srgb, var(${varName}) calc(<alpha-value> * 100%), transparent)`;

export default {
  content: [
    "./web/**/*.{ts,tsx,js,jsx,html}",
    "./src/**/*.{ts,tsx,js,jsx}",
    "./server/**/*.{js,mjs,html}",
  ],
  theme: {
    extend: {
      borderColor: {
        DEFAULT: "var(--border)",
      },
      colors: {
        "t-bg": cssColor("--bg-primary"),
        "t-panel": cssColor("--bg-secondary"),
        "t-surface": cssColor("--bg-surface"),
        "t-tertiary": cssColor("--bg-tertiary"),
        "t-border": cssColor("--border"),
        "t-accent": cssColor("--accent"),
        "t-danger": cssColor("--danger"),
        "t-muted": cssColor("--text-tertiary"),
      },
    },
  },
  plugins: [],
} satisfies Config;
