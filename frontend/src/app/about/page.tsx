import Link from "next/link";
import { ArrowLeft, Clapperboard } from "lucide-react";

export const metadata = { title: "About — Drashyam" };

export default function AboutPage() {
  return (
    <div className="mx-auto max-w-[1400px] px-4 pb-16 pt-28 sm:px-6">
      <Link
        href="/"
        className="inline-flex items-center gap-1.5 text-[13px] font-medium text-fog transition-colors hover:text-paper"
      >
        <ArrowLeft size={14} /> Back
      </Link>

      <div className="mx-auto mt-16 flex max-w-lg flex-col items-center text-center">
        <span className="flex h-16 w-16 items-center justify-center rounded-2xl bg-flame text-white">
          <Clapperboard size={28} strokeWidth={2} />
        </span>
        <h1 className="font-display mt-6 text-5xl uppercase tracking-[0.18em] text-paper">
          Drashyam
        </h1>
        <p className="mt-4 text-[15px] leading-relaxed text-mist">
          A streaming interface for the DRASHYAM catalog — search movies and
          shows, pick a quality and audio track, and start watching.
        </p>

        <div className="mt-10 w-full rounded-2xl border border-line bg-panel p-6">
          <p className="text-[12px] font-medium uppercase tracking-[0.18em] text-fog">
            Credits
          </p>
          <p className="mt-2 text-[15px] text-paper">
            Designed by <span className="font-semibold">Kartik Pareek</span>
          </p>
          <p className="mt-3 text-[12px] leading-relaxed text-fog">
            Drashyam does not host, upload or store any content. All metadata
            and streams are provided by third-party sources.
          </p>
        </div>

        <Link href="/search" className="btn btn-primary mt-8">
          Start watching
        </Link>
      </div>
    </div>
  );
}
