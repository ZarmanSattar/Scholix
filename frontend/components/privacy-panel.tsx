"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useAuth } from "@clerk/nextjs";

type ExportHandle = {
  id: string;
  expiresAt: string;
};

const FILENAME = "scholix-export.zip";

const EXPIRED =
  "That export has expired. Create a new export to download your data again.";

function messageFor(statusCode: number, apiBase: string): string {
  if (statusCode === 401) {
    return "Your sign-in was not accepted. Please sign in again.";
  }
  if (statusCode === 503) {
    return "The sign-in service is unavailable. Please try again in a moment.";
  }
  return `Something went wrong preparing your export (HTTP ${statusCode}). The server is at ${apiBase}.`;
}

function formatExpiry(value: string): string {
  const when = new Date(value);
  if (Number.isNaN(when.getTime())) return value;
  return when.toLocaleString();
}

export default function PrivacyPanel({ apiBase }: { apiBase: string }) {
  const { getToken } = useAuth();

  const [working, setWorking] = useState(false);
  const [handle, setHandle] = useState<ExportHandle | null>(null);
  const [error, setError] = useState<string | null>(null);

  const abortRef = useRef<AbortController | null>(null);
  const objectUrls = useRef<string[]>([]);

  useEffect(
    () => () => {
      abortRef.current?.abort();
      // Release anything still held if the panel goes away mid-download.
      for (const url of objectUrls.current) URL.revokeObjectURL(url);
      objectUrls.current = [];
    },
    [],
  );

  const token = useCallback(async (): Promise<string | null> => {
    try {
      return await getToken();
    } catch {
      // Never surface or log the token or the underlying error.
      return null;
    }
  }, [getToken]);

  function saveBlob(blob: Blob) {
    const url = URL.createObjectURL(blob);
    objectUrls.current.push(url);

    const link = document.createElement("a");
    link.href = url;
    link.download = FILENAME;
    document.body.appendChild(link);
    link.click();
    link.remove();

    // Revoke once the browser has taken the download over.
    window.setTimeout(() => {
      URL.revokeObjectURL(url);
      objectUrls.current = objectUrls.current.filter((held) => held !== url);
    }, 10_000);
  }

  /** Fetch an existing export as a blob and hand it to the browser. */
  async function download(exportId: string, signal: AbortSignal) {
    const bearer = await token();
    if (signal.aborted) return;

    if (!bearer) {
      setError("Your sign-in was not accepted. Please sign in again.");
      return;
    }

    let response: Response;
    try {
      // The token travels in the header only; it is never put in the URL,
      // where it could end up in history or server logs.
      response = await fetch(
        `${apiBase}/api/v1/me/exports/${exportId}/download`,
        {
          method: "GET",
          headers: { Authorization: `Bearer ${bearer}` },
          signal,
        },
      );
    } catch (caught) {
      if (signal.aborted || (caught as Error)?.name === "AbortError") return;
      setError(
        `Could not reach the server at ${apiBase}. Is the backend running?`,
      );
      return;
    }

    if (signal.aborted) return;

    if (response.status === 410 || response.status === 404) {
      setHandle(null);
      setError(EXPIRED);
      return;
    }

    if (!response.ok) {
      setError(messageFor(response.status, apiBase));
      return;
    }

    try {
      const blob = await response.blob();
      if (signal.aborted) return;
      saveBlob(blob);
    } catch {
      if (signal.aborted) return;
      setError("The export could not be read. Please try again.");
    }
  }

  function begin(): AbortSignal {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    setError(null);
    setWorking(true);
    return controller.signal;
  }

  async function createAndDownload() {
    const signal = begin();

    const bearer = await token();
    if (signal.aborted) return;

    if (!bearer) {
      setWorking(false);
      setError("Your sign-in was not accepted. Please sign in again.");
      return;
    }

    let response: Response;
    try {
      response = await fetch(`${apiBase}/api/v1/me/exports`, {
        method: "POST",
        headers: { Authorization: `Bearer ${bearer}` },
        signal,
      });
    } catch (caught) {
      if (signal.aborted || (caught as Error)?.name === "AbortError") return;
      setWorking(false);
      setError(
        `Could not reach the server at ${apiBase}. Is the backend running?`,
      );
      return;
    }

    if (signal.aborted) return;

    if (!response.ok) {
      setWorking(false);
      setError(messageFor(response.status, apiBase));
      return;
    }

    let created: ExportHandle;
    try {
      const body = (await response.json()) as {
        id: string;
        expires_at: string;
      };
      created = { id: body.id, expiresAt: body.expires_at };
    } catch {
      if (signal.aborted) return;
      setWorking(false);
      setError("The server sent a response we could not read.");
      return;
    }

    if (signal.aborted) return;
    setHandle(created);

    await download(created.id, signal);
    if (signal.aborted) return;
    setWorking(false);
  }

  async function downloadAgain() {
    if (handle === null) return;
    const signal = begin();
    await download(handle.id, signal);
    if (signal.aborted) return;
    setWorking(false);
  }

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-3">
        <button
          type="button"
          onClick={() => void createAndDownload()}
          disabled={working}
          className="border border-black bg-black px-4 py-1 text-white disabled:bg-white disabled:text-black"
        >
          {working ? "Preparing…" : "Export my data (ZIP)"}
        </button>

        {handle !== null && (
          <button
            type="button"
            onClick={() => void downloadAgain()}
            disabled={working}
            className="border border-black bg-white px-4 py-1 disabled:text-black"
          >
            Download again
          </button>
        )}
      </div>

      {handle !== null && (
        <p>Your export can be downloaded until {formatExpiry(handle.expiresAt)}.</p>
      )}

      {error !== null && <p className="border border-black p-3">{error}</p>}

      <p>Account deletion is not available yet.</p>
    </div>
  );
}
