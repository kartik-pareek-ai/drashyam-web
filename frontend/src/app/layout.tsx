import type { Metadata } from "next";
import { Suspense } from "react";
import { Geist } from "next/font/google";
import "./globals.css";
import { Navbar } from "@/components/Navbar";

const geistSans = Geist({
  variable: "--font-geist-sans",
  subsets: ["latin"],
});

export const metadata: Metadata = {
  title: "Drashyam — Stream Movies & Shows",
  description:
    "Search, stream and download movies, TV shows and live content powered by the DRASHYAM backend.",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="en" className={`${geistSans.variable} h-full antialiased`}>
      <body className="min-h-full flex flex-col bg-ink text-paper">
        <Suspense>
          <Navbar />
        </Suspense>
        <main className="flex-1 w-full">{children}</main>
      </body>
    </html>
  );
}
