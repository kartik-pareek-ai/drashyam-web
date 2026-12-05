"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useState } from "react";
import { Clapperboard, Download, Heart, History, Home, Search } from "lucide-react";

const NAV = [
  { href: "/", label: "Home", icon: Home },
  { href: "/search", label: "Search", icon: Search },
  { href: "/history", label: "History", icon: History },
  { href: "/favorites", label: "Favorites", icon: Heart },
  { href: "/downloads", label: "Downloads", icon: Download },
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
    <header className="sticky top-0 z-40 border-b border-line bg-ink/85 backdrop-blur-md">
      <div className="mx-auto flex h-14 max-w-[1400px] items-center gap-4 px-4 sm:px-6">
        <Link href="/" className="flex items-center gap-2 shrink-0" aria-label="Drashyam home">
          <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-flame text-white">
            <Clapperboard size={17} strokeWidth={2.2} />
          </span>
          <span className="text-[15px] font-bold tracking-tight hidden sm:block">
            Drashyam
          </span>
        </Link>

        <nav className="hidden md:flex items-center gap-1 ml-2">
          {NAV.map(({ href, label, icon: Icon }) => {
            const active = href === "/" ? pathname === "/" : pathname.startsWith(href);
            return (
              <Link
                key={href}
                href={href}
                className={`flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-[13px] font-medium transition-colors ${
                  active
                    ? "bg-white/10 text-paper"
                    : "text-fog hover:text-paper hover:bg-white/5"
                }`}
              >
                <Icon size={14} />
                {label}
              </Link>
            );
          })}
        </nav>

        <form onSubmit={onSearch} className="flex-1 max-w-md ml-auto md:ml-4">
          <div className="relative">
            <Search
              size={15}
              className="absolute left-3 top-1/2 -translate-y-1/2 text-fog pointer-events-none"
            />
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search movies, shows..."
              className="field !py-2 !pl-9 !rounded-full !bg-panel"
              aria-label="Search"
            />
          </div>
        </form>
      </div>

      {/* mobile nav */}
      <nav className="md:hidden flex items-center gap-1 overflow-x-auto px-3 pb-2 no-scrollbar">
        {NAV.map(({ href, label, icon: Icon }) => {
          const active = href === "/" ? pathname === "/" : pathname.startsWith(href);
          return (
            <Link
              key={href}
              href={href}
              className={`flex items-center gap-1.5 rounded-full px-3 py-1.5 text-[12px] font-medium whitespace-nowrap transition-colors ${
                active ? "bg-white/10 text-paper" : "text-fog"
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
