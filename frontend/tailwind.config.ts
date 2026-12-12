import type { Config } from "tailwindcss";

/** OKLCH token with Tailwind's opacity modifier (bg-hook/40 etc.). Same values as :root in app/globals.css. */
const ok = (l: number, c: number, h: number) => `oklch(${l} ${c} ${h} / <alpha-value>)`;

const config: Config = {
  content: ["./app/**/*.{ts,tsx}", "./components/**/*.{ts,tsx}"],
  theme: {
    extend: {
      // "Test pressing" palette. NOTE: `white` and `black` stay remapped (from the first dark theme)
      // so the projector screens' classes flip without touching every screen:
      //   text-white / bg-white/5 / ring-white  → ink
      //   text-black / bg-black/70              → paper
      // Use bg-[#fff] where real white is needed regardless (QR code).
      colors: {
        white: ok(0.22, 0.025, 45), // ink
        black: ok(0.948, 0.017, 84), // paper
        ink: ok(0.22, 0.025, 45),
        card: ok(0.948, 0.017, 84),
        stage: ok(0.948, 0.017, 84),
        panel: ok(0.918, 0.025, 82), // paper-2
        line: ok(0.84, 0.03, 75), // a rule on paper
        muted: ok(0.47, 0.022, 55), // between ink-2 and ink-3, AA on paper
        hook: ok(0.6, 0.205, 33), // promo red: our pick
        replay: ok(0.42, 0.1, 252), // fans blue: fan data
      },
      fontFamily: {
        sans: ["var(--f-text)"],
        display: ["var(--f-display)"],
        mono: ["var(--f-mono)"],
      },
      borderRadius: { md: "2px", lg: "2px", xl: "2px", "2xl": "2px", "3xl": "2px" },
      fontWeight: { extrabold: "500", bold: "500", semibold: "500" },
      fontSize: {
        body: ["20px", "1.45"],
        lead: ["28px", "1.3"],
        big: ["112px", "1"],
        huge: ["220px", "0.95"],
      },
    },
  },
  plugins: [],
};
export default config;
