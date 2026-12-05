"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Check, Download, Loader2 } from "lucide-react";
import { createDownload } from "@/lib/api";

export function DownloadButton({
  sessionId,
  filename,
  kind,
}: {
  sessionId: string;
  filename?: string;
  kind: "file" | "dash" | "hls";
}) {
  const router = useRouter();
  const [state, setState] = useState<"idle" | "working" | "done" | "error">("idle");

  if (kind !== "file") {
    return (
      <span
        className="btn btn-ghost opacity-60"
        title="DASH/HLS downloads are not supported yet"
      >
        <Download size={15} />
        Download
      </span>
    );
  }

  async function start() {
    if (state === "working" || state === "done") return;
    setState("working");
    try {
      await createDownload(sessionId, filename);
      setState("done");
      setTimeout(() => router.push("/downloads"), 600);
    } catch {
      setState("error");
      setTimeout(() => setState("idle"), 2500);
    }
  }

  return (
    <button type="button" className="btn btn-ghost" onClick={start} disabled={state === "working" || state === "done"}>
      {state === "working" ? (
        <Loader2 size={15} className="animate-spin" />
      ) : state === "done" ? (
        <Check size={15} className="text-moss" />
      ) : (
        <Download size={15} />
      )}
      {state === "done" ? "Queued" : state === "error" ? "Failed — retry" : "Download"}
    </button>
  );
}
