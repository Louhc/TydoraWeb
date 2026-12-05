import type { Config } from "tailwindcss";

export default {
  content: [
    "./web/**/*.{ts,tsx,js,jsx,html}",
    "./src/**/*.{ts,tsx,js,jsx}",
    "./server/**/*.{js,mjs,html}",
  ],
  theme: {
    extend: {},
  },
  plugins: [],
} satisfies Config;
