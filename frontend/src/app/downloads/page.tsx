"use client";

import { useCallback, useEffect, useState } from "react";
import { Download, FileVideo, Trash2, XCircle } from "lucide-react";
import {
  cancelDownload,
  downloadFileUrl,
  downloads,
  removeDownload,
} from "@/lib/api";
import type { DownloadJob } from "@/lib/types";
import { formatBytes } from "@/lib/utils";

const STATUS_LABEL: Record<string, string> = {
  queued: "Queued",
  downloading: "Downloading",
  paused: "Paused",
  completed: "Completed",
  failed: "Failed",
  cancelled: "Cancelled",
};

export default function DownloadsPage() {
  const [jobs, setJobs] = useState<DownloadJob[]>([]);
  const [loading, setLoading] = useState(true);

  const refresh = useCallback(() => {
    downloads()
      .then(setJobs)
      .catch(() => {})
      .finally(() => setLoading(false));
  }, []);

  useEffect(() => {
    refresh();
    const t = setInterval(refresh, 2000);
    return () => clearInterval(t);
  }, [refresh]);

  async function cancel(id: string) {
    await cancelDownload(id).catch(() => {});
    refresh();
  }
  async function remove(id: string) {
    await removeDownload(id).catch(() => {});
    refresh();
  }

  return (
    <div className="mx-auto max-w-[1400px] px-4 py-8 sm:px-6">
      <h1 className="text-2xl font-bold tracking-tight">Downloads</h1>
      <p className="mt-1 text-[14px] text-fog">
        Files are saved on the machine running the backend.
      </p>

      <div className="mt-6 space-y-3">
        {loading && (
          <>
            {[0, 1].map((i) => (
              <div key={i} className="skeleton h-20 w-full rounded-xl" />
            ))}
          </>
        )}

        {!loading && jobs.length === 0 && (
          <div className="mt-16 flex flex-col items-center gap-3 text-center">
            <FileVideo size={28} className="text-fog" />
            <p className="text-[15px] text-fog">No downloads yet.</p>
          </div>
        )}

        {jobs.map((job) => {
          const pct =
            job.total && job.total > 0
              ? Math.min(100, (job.downloaded / job.total) * 100)
              : job.status === "completed"
                ? 100
                : 0;
          const active = job.status === "downloading" || job.status === "queued";
          return (
            <div
              key={job.id}
              className="rounded-xl border border-line bg-panel p-4"
            >
              <div className="flex items-center gap-3">
                <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-panel-2 text-fog">
                  <Download size={16} />
                </span>
                <div className="min-w-0 flex-1">
                  <p className="truncate text-[14px] font-medium">{job.filename}</p>
                  <p className="mt-0.5 text-[12px] text-fog">
                    {STATUS_LABEL[job.status]}
                    {job.total
                      ? ` · ${formatBytes(job.downloaded)} / ${formatBytes(job.total)}`
                      : ` · ${formatBytes(job.downloaded)}`}
                    {job.bytes_per_second > 0 &&
                      ` · ${formatBytes(job.bytes_per_second)}/s`}
                  </p>
                  {job.error && (
                    <p className="mt-1 text-[12px] text-red-400">{job.error}</p>
                  )}
                </div>
                <div className="flex shrink-0 items-center gap-1.5">
                  {job.status === "completed" && (
                    <a
                      href={downloadFileUrl(job.id)}
                      className="btn btn-primary !px-3 !py-1.5 !text-[12px]"
                    >
                      Save
                    </a>
                  )}
                  {active && (
                    <button
                      type="button"
                      className="icon-btn"
                      onClick={() => cancel(job.id)}
                      aria-label="Cancel download"
                    >
                      <XCircle size={16} />
                    </button>
                  )}
                  <button
                    type="button"
                    className="icon-btn"
                    onClick={() => remove(job.id)}
                    aria-label="Remove"
                  >
                    <Trash2 size={15} />
                  </button>
                </div>
              </div>
              <div className="mini-progress mt-3">
                <div style={{ width: `${pct}%` }} />
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
