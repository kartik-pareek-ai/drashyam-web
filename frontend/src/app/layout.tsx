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
  title: "Drashyam — Stream Movies & Shows",
  description:
    "Search and stream movies, TV shows and live content through the DRASHYAM catalog.",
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
        <footer className="border-t border-line">
          <div className="mx-auto flex max-w-[1400px] flex-col items-center gap-1 px-4 py-6 text-center sm:px-6">
            <p className="font-display text-lg uppercase tracking-[0.2em] text-paper/80">
              Drashyam
            </p>
            <p className="text-[12px] text-fog">
              Designed by{" "}
              <span className="font-medium text-flame/80">Kartik Pareek</span>
            </p>
            <p className="mt-1 max-w-md text-[11px] leading-relaxed text-fog/70">
              Drashyam does not host, upload or store any content. All
              metadata and streams are provided by third-party sources.
            </p>
          </div>
        </footer>
      </body>
    </html>
  );
}
