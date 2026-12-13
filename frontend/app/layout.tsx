import type { Metadata, Viewport } from "next";
import Link from "next/link";
import "./globals.css";
import { gambarino, jetbrains, switzer } from "./fonts";
import { DemoNav } from "@/components/DemoNav";
import { LabelStrip } from "@/components/press/LabelStrip";
import { StageMode } from "@/components/press/StageMode";
import { Toaster } from "@/components/press/Toast";

export const metadata: Metadata = {
  title: "Hook Engine",
  description: "From the audio alone, Hook Engine circles the 15 seconds of a song most likely to become its TikTok sound.",
};

export const viewport: Viewport = { themeColor: "#f1ebe0" };

/**
 * Projector screens (/demo, /vote/present, /clips, /markets/…) are designed for 1920×1080: on a smaller (or larger) window
 * the whole stage is zoomed to fit, so a laptop shows exactly what the room will see. Phones (< 800 px) are left
 * alone. The redesigned pages are fluid and never zoomed. Must match isStagePath() in components/press/StageMode.tsx.
 */
const FIT_STAGE = `(function(){var d=document.documentElement;function s(p){return p==="/demo"||p==="/vote/present"||p==="/clips"||p.indexOf("/markets/")===0}d.classList.toggle("stage",s(location.pathname));function f(){var w=innerWidth,h=innerHeight,z=(!d.classList.contains("stage")||w<800)?1:Math.min(w/1920,h/1080);d.style.zoom=String(z);d.style.setProperty("--z",String(z))}window.__fitStage=f;f();addEventListener("resize",f)})()`;

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" suppressHydrationWarning className={`${gambarino.variable} ${switzer.variable} ${jetbrains.variable}`}>
      <head>
        <script dangerouslySetInnerHTML={{ __html: FIT_STAGE }} />
      </head>
      <body>
        <a className="sr" href="#content">
          Skip to content
        </a>
        <StageMode />
        <LabelStrip />
        <div id="content" tabIndex={-1} className="flex flex-1 flex-col outline-none">
          {children}
        </div>
        <footer className="site">
          <div className="wrap">
            <span>Global Records songs used with the label’s permission; the rest under Creative Commons Attribution.</span>
            <Link href="/credits">Music credits</Link>
          </div>
        </footer>
        <Toaster />
        <DemoNav />
      </body>
    </html>
  );
}
