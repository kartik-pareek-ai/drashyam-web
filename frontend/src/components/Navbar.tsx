"use client";

import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { Bell, ChevronDown, Search, User, X } from "lucide-react";

const NAV = [
  { href: "/", label: "Home" },
  { href: "/search?type=series", label: "TV Shows", type: "series" },
  { href: "/search?type=movie", label: "Movies", type: "movie" },
  { href: "/search?type=anime", label: "Anime", type: "anime" },
  { href: "/search?type=games", label: "Games", type: "games" },
  { href: "/search?type=livetv", label: "LiveTV", type: "livetv" },
  { href: "/search?type=sports", label: "Sports", type: "sports" },
  { href: "/search?type=torrents", label: "Torrents", type: "torrents" },
  { href: "/favorites", label: "My List" },
  { href: "/search?type=language", label: "Browse by Language", type: "language" },
];

export function Navbar() {
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const router = useRouter();
  const [searchOpen, setSearchOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [menuOpen, setMenuOpen] = useState<"bell" | "user" | null>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const currentType = searchParams.get("type") ?? "";

  useEffect(() => {
    function onClick(e: MouseEvent) {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setMenuOpen(null);
      }
    }
    document.addEventListener("mousedown", onClick);
    return () => document.removeEventListener("mousedown", onClick);
  }, []);

  function onSearch(e: React.FormEvent) {
    e.preventDefault();
    const q = query.trim();
    if (q) router.push(`/search?q=${encodeURIComponent(q)}`);
    setSearchOpen(false);
  }

  function isActive(item: (typeof NAV)[number]) {
    if (item.href === "/") return pathname === "/";
    if (item.href === "/favorites") return pathname === "/favorites";
    if (item.type) return pathname === "/search" && currentType === item.type;
    return pathname.startsWith(item.href);
  }

  return (
    <header className="fixed inset-x-0 top-0 z-50 border-b border-white/[0.07] bg-[#0a0a0c]/90 backdrop-blur-xl">
      <div className="mx-auto flex h-14 max-w-[1600px] items-center gap-4 px-4 sm:px-6">
        <Link
          href="/"
          className="group flex shrink-0 items-center gap-2"
          aria-label="Drishyam home"
        >
          <span className="grid h-8 w-8 place-items-center rounded-md bg-accent shadow-lg shadow-accent/30 transition-transform duration-200 group-hover:scale-105">
            <span className="font-display pt-0.5 text-[17px] leading-none text-white">
              DR
            </span>
          </span>
          <span className="font-display hidden text-[22px] uppercase leading-none tracking-[0.12em] text-white sm:inline">
            Drishyam
          </span>
        </Link>

        <nav className="no-scrollbar flex min-w-0 flex-1 items-center gap-4 overflow-x-auto sm:gap-5">
          {NAV.map((item) => {
            const active = isActive(item);
            return (
              <Link
                key={item.label}
                href={item.href}
                className={`relative shrink-0 py-1 text-[12px] font-medium transition-colors duration-200 sm:text-[13px] ${
                  active ? "text-white" : "text-white/55 hover:text-white"
                }`}
              >
                {item.label}
                <span
                  className={`absolute inset-x-0 -bottom-1 h-0.5 rounded-full bg-accent transition-opacity duration-200 ${
                    active ? "opacity-100" : "opacity-0"
                  }`}
                />
              </Link>
            );
          })}
        </nav>
        <div className="flex-1 lg:hidden" />

        <div className="flex shrink-0 items-center gap-1">
          {searchOpen ? (
            <form onSubmit={onSearch} className="relative">
              <Search
                size={15}
                className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-white/40"
              />
              <input
                autoFocus
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                onBlur={() => !query && setSearchOpen(false)}
                placeholder="Search…"
                className="w-44 rounded-full border border-white/15 bg-white/[0.08] py-1.5 pl-9 pr-8 text-[13px] text-white outline-none backdrop-blur-md transition-all focus:w-60 focus:border-white/30 sm:w-56 sm:focus:w-72"
                aria-label="Search"
              />
              <button
                type="button"
                onClick={() => {
                  setSearchOpen(false);
                  setQuery("");
                }}
                className="absolute right-2 top-1/2 -translate-y-1/2 text-white/40 hover:text-white"
                aria-label="Close search"
              >
                <X size={14} />
              </button>
            </form>
          ) : (
            <button
              type="button"
              className="icon-btn"
              onClick={() => setSearchOpen(true)}
              aria-label="Search"
            >
              <Search size={19} />
            </button>
          )}

          <div className="flex items-center gap-1" ref={menuRef}>
          <div className="relative">
            <button
              type="button"
              className="icon-btn relative"
              onClick={() => setMenuOpen(menuOpen === "bell" ? null : "bell")}
              aria-label="Notifications"
            >
              <Bell size={19} />
              <span className="absolute right-1.5 top-1.5 h-2 w-2 rounded-full bg-accent" />
            </button>
            {menuOpen === "bell" && (
              <div className="absolute right-0 top-11 w-64 rounded-xl border border-white/10 bg-[#18181d] p-3 shadow-2xl shadow-black/60">
                <p className="px-1 pb-2 text-[12px] font-semibold uppercase tracking-wide text-white/50">
                  Notifications
                </p>
                <p className="px-1 py-2 text-[13px] text-white/60">
                  No new notifications.
                </p>
              </div>
            )}
          </div>

          <div className="relative">
            <button
              type="button"
              className="icon-btn"
              onClick={() => setMenuOpen(menuOpen === "user" ? null : "user")}
              aria-label="Account"
            >
              <span className="grid h-7 w-7 place-items-center rounded-full bg-white/10">
                <User size={15} />
              </span>
            </button>
            {menuOpen === "user" && (
              <div className="absolute right-0 top-11 w-48 overflow-hidden rounded-xl border border-white/10 bg-[#18181d] py-1 shadow-2xl shadow-black/60">
                {[
                  { href: "/favorites", label: "My List" },
                  { href: "/history", label: "History" },
                  { href: "/search", label: "Browse all" },
                ].map((l) => (
                  <Link
                    key={l.href}
                    href={l.href}
                    onClick={() => setMenuOpen(null)}
                    className="flex items-center gap-2 px-4 py-2 text-[13px] text-white/75 transition-colors hover:bg-white/5 hover:text-white"
                  >
                    <ChevronDown size={12} className="-rotate-90 text-white/40" />
                    {l.label}
                  </Link>
                ))}
              </div>
            )}
          </div>
          </div>
        </div>
      </div>
    </header>
  );
}
