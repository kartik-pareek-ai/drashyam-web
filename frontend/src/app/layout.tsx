import type { Metadata } from "next";
import { Suspense } from "react";
import { Bebas_Neue, Geist } from "next/font/google";
import "./globals.css";
import { Navbar } from "@/components/Navbar";

const geistSans = Geist({
  variable: "--font-geist-sans",
  subsets: ["latin"],
});

const bebasNeue = Bebas_Neue({
  variable: "--font-bebas-neue",
  subsets: ["latin"],
  weight: "400",
});

export const metadata: Metadata = {
  title: "Drishyam — Stream Movies & Shows",
  description:
    "Search and stream movies, TV shows, anime and more through the DRISHYAM catalog.",
  verification: {
    google: "aRqhfGjo8VcSgzJvUiZi6JLXGt2YYhPuTlmuZRFEhqU",
  },
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html
      lang="en"
      className={`${geistSans.variable} ${bebasNeue.variable} h-full antialiased`}
    >
      <body className="min-h-full flex flex-col bg-ink text-paper">
        <Suspense>
          <Navbar />
        </Suspense>
        <main className="flex-1 w-full">{children}</main>
        <footer className="border-t border-white/[0.07]">
          <div className="mx-auto flex max-w-[1600px] flex-col items-center gap-2 px-4 py-8 text-center sm:px-6">
            <p className="font-display text-lg uppercase tracking-[0.2em] text-white/80">
              Drishyam
            </p>
            <p className="text-[12px] text-fog">
              Powered by MovieBox catalog · Drishyam © 2026 · Designed by{" "}
              <span className="font-medium text-accent/80">Kartik Pareek</span>
            </p>
            <p className="mt-1 max-w-md text-[11px] leading-relaxed text-fog/70">
              Drishyam does not host, upload or store any media files on its
              servers. All metadata and streams are aggregated from publicly
              available third-party sources.
            </p>
          </div>
        </footer>
      </body>
    </html>
  );
}
