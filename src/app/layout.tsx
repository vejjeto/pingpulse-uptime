import { Providers } from "@/components/providers";
import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "PingPulse — Monitor de Uptime, Latencia P95 & Páginas de Estado",
  description:
    "Monitor HTTP de disponibilidad con anti-SSRF DNS, percentiles P50/P95/P99, inspector SSL/TLS, alertas HMAC y badges SVG dinámicos.",
  openGraph: {
    title: "PingPulse — Monitor de Uptime, Latencia P95 & Páginas de Estado",
    description:
      "Monitor HTTP de disponibilidad con anti-SSRF DNS, percentiles P50/P95/P99, inspector SSL/TLS, alertas HMAC y badges SVG dinámicos.",
    type: "website",
    locale: "es_ES",
  },
  twitter: {
    card: "summary_large_image",
    title: "PingPulse — Monitor de Uptime, Latencia P95 & Páginas de Estado",
    description:
      "Monitor HTTP de disponibilidad con anti-SSRF DNS, percentiles P50/P95/P99, inspector SSL/TLS, alertas HMAC y badges SVG dinámicos.",
  },
};

const THEME_INIT_SCRIPT = `
(function() {
  try {
    var stored = localStorage.getItem('theme');
    if (stored === 'light') {
      document.documentElement.classList.remove('dark');
    } else {
      document.documentElement.classList.add('dark');
    }
  } catch (e) {}
})();
`;

export default function RootLayout({
  children,
}: { children: React.ReactNode }) {
  return (
    <html lang="es" className="dark" suppressHydrationWarning>
      <head>
        {/* biome-ignore lint/security/noDangerouslySetInnerHtml: zero-FOUC theme bootstrap */}
        <script dangerouslySetInnerHTML={{ __html: THEME_INIT_SCRIPT }} />
      </head>
      <body className="antialiased selection:bg-indigo-500/30 selection:text-indigo-200">
        <Providers>{children}</Providers>
      </body>
    </html>
  );
}
