"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useState } from "react";
import { Search } from "lucide-react";

const NAV = [
  { href: "/", label: "Home" },
  { href: "/search", label: "Search" },
  { href: "/history", label: "History" },
  { href: "/favorites", label: "Favorites" },
];

export function Navbar() {
  const pathname = usePathname();
  const router = useRouter();
  const [query, setQuery] = useState("");

  function onSearch(e: React.FormEvent) {
    e.preventDefault();
    const q = query.trim();
    if (q) router.push(`/search?q=${encodeURIComponent(q)}`);
  }

  return (
    <header className="fixed inset-x-0 top-0 z-50 border-b border-line/70 bg-ink/85 backdrop-blur-xl">
      <div className="mx-auto flex h-16 max-w-[1400px] items-center gap-4 px-4 sm:px-6">
        <Link
          href="/"
          className="group flex shrink-0 items-center gap-2.5"
          aria-label="Drashyam home"
        >
          <span className="grid h-9 w-9 place-items-center rounded-xl bg-gradient-to-br from-flame to-flame-deep shadow-lg shadow-flame/25 transition-transform duration-200 group-hover:scale-105">
            <span className="font-display pt-0.5 text-[24px] leading-none text-white">
              D
            </span>
          </span>
          <span className="font-display hidden text-[24px] uppercase leading-none tracking-[0.14em] text-paper sm:inline">
            Drashyam
          </span>
        </Link>

        <form onSubmit={onSearch} className="mx-auto w-full max-w-md">
          <div className="relative">
            <Search
              size={15}
              className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-white/40"
            />
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Titles, people, genres"
              className="w-full rounded-full border border-white/10 bg-white/[0.07] py-2 pl-10 pr-4 text-[13px] text-white backdrop-blur-md transition-colors placeholder:text-white/35 focus:border-white/25 focus:bg-white/[0.1] focus:outline-none"
              aria-label="Search"
            />
          </div>
        </form>

        <div className="hidden w-24 sm:block" aria-hidden />
      </div>

      <nav
        className="border-t border-line/40"
        aria-label="Primary"
      >
        <div className="no-scrollbar mx-auto flex max-w-[1400px] items-center gap-6 overflow-x-auto px-4 sm:gap-8 sm:px-6">
          {NAV.map(({ href, label }) => {
            const active =
              href === "/" ? pathname === "/" : pathname.startsWith(href);
            return (
              <Link
                key={href}
                href={href}
                className={`relative py-2.5 text-[13px] font-medium transition-colors duration-200 ${
                  active ? "text-white" : "text-white/55 hover:text-white"
                }`}
              >
                {label}
                <span
                  className={`absolute inset-x-0 -bottom-px h-0.5 rounded-full bg-flame transition-opacity duration-200 ${
                    active ? "opacity-100" : "opacity-0"
                  }`}
                />
              </Link>
            );
          })}
        </div>
      </nav>
    </header>
  );
}
