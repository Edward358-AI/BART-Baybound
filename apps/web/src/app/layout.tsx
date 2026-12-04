import { SITE_METADATA, STORAGE_KEYS } from "@tidebound/bart-ui";
import type { Metadata } from "next";
import { Manrope } from "next/font/google";
import type { ReactNode } from "react";

import { ServiceWorkerRegistrar } from "@/components/shell/ServiceWorkerRegistrar";
import { LiveDataProvider } from "@/lib/live-data";
import { PreferencesProvider } from "@/lib/preferences";

import "./globals.css";

const manrope = Manrope({
  subsets: ["latin"],
  weight: ["400", "500", "600"],
  variable: "--font-sans",
  display: "swap",
});

export const metadata: Metadata = {
  // Link previews need absolute URLs. On Vercel, fall back to the project's production domain.
  metadataBase: new URL(
    process.env.NEXT_PUBLIC_SITE_URL ??
      (process.env.VERCEL_PROJECT_PRODUCTION_URL
        ? `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}`
        : "http://localhost:3000"),
  ),
  title: {
    default: SITE_METADATA.defaultTitle,
    template: "%s | Tidebound",
  },
  description: SITE_METADATA.defaultDescription,
  appleWebApp: {
    capable: true,
    title: "Tidebound",
    statusBarStyle: "black-translucent",
  },
};

const THEME_INIT_SCRIPT = `(function(){try{var k=${JSON.stringify(STORAGE_KEYS.theme)};var m=localStorage.getItem(k)||"dark";var t=m==="system"?(window.matchMedia("(prefers-color-scheme: light)").matches?"light":"dark"):(m==="light"?"light":"dark");document.documentElement.dataset.theme=t;document.documentElement.style.colorScheme=t;var meta=document.querySelector('meta[name="theme-color"]');if(meta)meta.setAttribute("content",t==="light"?"#FFFFFF":"#000000");}catch(e){}})();`;

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" data-theme="dark" className={manrope.variable} suppressHydrationWarning>
      <head>
        <meta name="theme-color" content="#000000" />
        <script dangerouslySetInnerHTML={{ __html: THEME_INIT_SCRIPT }} />
      </head>
      <body>
        <PreferencesProvider>
          <LiveDataProvider>{children}</LiveDataProvider>
        </PreferencesProvider>
        <ServiceWorkerRegistrar />
      </body>
    </html>
  );
}
