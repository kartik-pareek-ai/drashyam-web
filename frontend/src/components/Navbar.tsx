"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useState } from "react";
import { Clapperboard, Heart, History, Home, Info, Search } from "lucide-react";

const NAV = [
  { href: "/", label: "Home", icon: Home },
  { href: "/search", label: "Search", icon: Search },
  { href: "/history", label: "History", icon: History },
  { href: "/favorites", label: "Favorites", icon: Heart },
  { href: "/about", label: "About", icon: Info },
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
    <header className="fixed inset-x-0 top-0 z-50 bg-gradient-to-b from-black/85 via-black/45 to-transparent">
      <div className="mx-auto flex h-16 max-w-[1400px] items-center gap-5 px-4 sm:px-6">
        <Link
          href="/"
          className="group flex shrink-0 items-center gap-2.5"
          aria-label="Drashyam home"
        >
          <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-flame text-white transition-transform duration-200 group-hover:scale-105">
            <Clapperboard size={16} strokeWidth={2.2} />
          </span>
          <span className="font-display text-[22px] uppercase leading-none tracking-[0.14em] text-paper">
            Drashyam
          </span>
        </Link>

        <nav className="hidden items-center gap-1 md:flex" aria-label="Primary">
          {NAV.map(({ href, label }) => {
            const active =
              href === "/" ? pathname === "/" : pathname.startsWith(href);
            return (
              <Link
                key={href}
                href={href}
                className={`relative rounded-full px-3.5 py-1.5 text-[13.5px] font-medium transition-colors duration-200 ${
                  active
                    ? "bg-white/10 text-white"
                    : "text-white/60 hover:bg-white/5 hover:text-white"
                }`}
              >
                {label}
              </Link>
            );
          })}
        </nav>

        <form onSubmit={onSearch} className="ml-auto hidden w-full max-w-xs sm:block">
          <div className="relative">
            <Search
              size={15}
              className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-white/40"
            />
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search titles..."
              className="w-full rounded-full border border-white/10 bg-white/[0.07] py-2 pl-10 pr-4 text-[13px] text-white backdrop-blur-md transition-colors placeholder:text-white/35 focus:border-white/25 focus:bg-white/[0.1] focus:outline-none"
              aria-label="Search"
            />
          </div>
        </form>
      </div>

      {/* mobile nav */}
      <nav
        className="flex items-center gap-1 overflow-x-auto px-3 pb-3 no-scrollbar md:hidden"
        aria-label="Primary mobile"
      >
        {NAV.map(({ href, label, icon: Icon }) => {
          const active =
            href === "/" ? pathname === "/" : pathname.startsWith(href);
          return (
            <Link
              key={href}
              href={href}
              className={`flex items-center gap-1.5 rounded-full px-3 py-1.5 text-[12px] font-medium whitespace-nowrap transition-colors ${
                active
                  ? "bg-white/15 text-white"
                  : "bg-white/[0.06] text-white/60"
              }`}
            >
              <Icon size={13} />
              {label}
            </Link>
          );
        })}
      </nav>
    </header>
  );
}
