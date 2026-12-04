"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useAuth } from "@clerk/nextjs";

export type Project = {
  id: string;
  name: string;
  created_at: string;
};

type Status =
  | { kind: "loading" }
  | { kind: "ready" }
  | { kind: "error"; message: string };

const MAX_NAME = 200;
const EMPTY_NAME = "Project name cannot be empty.";

function storageKey(userId: string): string {
  return `scholix:active-project:${userId}`;
}

function readActiveId(userId: string): string | null {
  try {
    return window.localStorage.getItem(storageKey(userId));
  } catch {
    // Private mode or blocked site data: fall back to no stored choice.
    return null;
  }
}

function writeActiveId(userId: string, projectId: string): void {
  try {
    window.localStorage.setItem(storageKey(userId), projectId);
  } catch {
    // Remembering the active project is a convenience, never required.
  }
}

function messageFor(statusCode: number, action: "load" | "save"): string {
  if (statusCode === 422) {
    return `That project name was not accepted. Use 1 to ${MAX_NAME} characters with no line breaks.`;
  }
  if (statusCode === 401) {
    return "Your sign-in was not accepted. Please sign in again.";
  }
  if (statusCode === 503) {
    return "The sign-in service is unavailable. Please try again in a moment.";
  }
  return action === "load"
    ? `Something went wrong loading your projects (HTTP ${statusCode}).`
    : `Something went wrong creating the project (HTTP ${statusCode}).`;
}

export default function ProjectsPanel({
  apiBase,
  userId,
}: {
  apiBase: string;
  userId: string;
}) {
  const { getToken } = useAuth();

  const [projects, setProjects] = useState<Project[]>([]);
  const [status, setStatus] = useState<Status>({ kind: "loading" });
  const [activeId, setActiveId] = useState<string | null>(null);

  const [name, setName] = useState("");
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);

  const [reloads, setReloads] = useState(0);

  const loadAbort = useRef<AbortController | null>(null);
  const createAbort = useRef<AbortController | null>(null);

  useEffect(
    () => () => {
      loadAbort.current?.abort();
      createAbort.current?.abort();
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

  useEffect(() => {
    loadAbort.current?.abort();
    const controller = new AbortController();
    loadAbort.current = controller;
    const signal = controller.signal;

    async function load() {
      setStatus({ kind: "loading" });

      const bearer = await token();
      if (signal.aborted) return;

      if (!bearer) {
        setStatus({
          kind: "error",
          message: "Your sign-in was not accepted. Please sign in again.",
        });
        return;
      }

      let response: Response;
      try {
        response = await fetch(`${apiBase}/api/v1/projects`, {
          method: "GET",
          headers: { Authorization: `Bearer ${bearer}` },
          signal,
        });
      } catch (error) {
        if (signal.aborted || (error as Error)?.name === "AbortError") return;
        setStatus({
          kind: "error",
          message: `Could not reach the server at ${apiBase}. Is the backend running?`,
        });
        return;
      }

      if (signal.aborted) return;

      if (!response.ok) {
        setStatus({ kind: "error", message: messageFor(response.status, "load") });
        return;
      }

      try {
        const loaded = (await response.json()) as Project[];
        if (signal.aborted) return;

        setProjects(loaded);

        // Restore the remembered project, but only if it is still one of
        // this user's projects; otherwise fall back to the newest.
        const stored = readActiveId(userId);
        const restored =
          stored !== null && loaded.some((project) => project.id === stored)
            ? stored
            : (loaded[0]?.id ?? null);
        setActiveId(restored);
        if (restored !== null && restored !== stored) {
          writeActiveId(userId, restored);
        }

        setStatus({ kind: "ready" });
      } catch {
        if (signal.aborted) return;
        setStatus({
          kind: "error",
          message: "The server sent a response we could not read.",
        });
      }
    }

    void load();
    return () => controller.abort();
  }, [apiBase, userId, token, reloads]);

  function activate(projectId: string) {
    setActiveId(projectId);
    writeActiveId(userId, projectId);
  }

  async function create() {
    const trimmed = name.trim();
    if (trimmed === "") {
      setCreateError(EMPTY_NAME);
      return;
    }

    createAbort.current?.abort();
    const controller = new AbortController();
    createAbort.current = controller;
    const signal = controller.signal;

    setCreating(true);
    setCreateError(null);

    const bearer = await token();
    if (signal.aborted) return;

    if (!bearer) {
      setCreating(false);
      setCreateError("Your sign-in was not accepted. Please sign in again.");
      return;
    }

    let response: Response;
    try {
      response = await fetch(`${apiBase}/api/v1/projects`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${bearer}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ name: trimmed }),
        signal,
      });
    } catch (error) {
      if (signal.aborted || (error as Error)?.name === "AbortError") return;
      setCreating(false);
      setCreateError(
        `Could not reach the server at ${apiBase}. Is the backend running?`,
      );
      return;
    }

    if (signal.aborted) return;

    if (!response.ok) {
      setCreating(false);
      setCreateError(messageFor(response.status, "save"));
      return;
    }

    try {
      const created = (await response.json()) as Project;
      if (signal.aborted) return;
      // Newest first, matching the order the server returns.
      setProjects((current) => [created, ...current]);
      setActiveId(created.id);
      writeActiveId(userId, created.id);
      setName("");
      setCreating(false);
    } catch {
      if (signal.aborted) return;
      setCreating(false);
      setCreateError(
        "The project may have been created, but the reply was unreadable.",
      );
    }
  }

  const active = projects.find((project) => project.id === activeId) ?? null;

  return (
    <div className="flex flex-col gap-4">
      <form
        className="flex flex-col gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          void create();
        }}
      >
        <label className="flex flex-col gap-1">
          <span className="font-medium">New project name</span>
          <input
            type="text"
            value={name}
            maxLength={MAX_NAME}
            onChange={(event) => {
              setName(event.target.value);
              setCreateError(null);
            }}
            className="border border-black bg-white px-2 py-1"
          />
        </label>
        <div>
          <button
            type="submit"
            disabled={creating}
            className="border border-black bg-black px-4 py-1 text-white disabled:bg-white disabled:text-black"
          >
            {creating ? "Creating…" : "Create"}
          </button>
        </div>
        {createError !== null && (
          <p className="border border-black p-3">{createError}</p>
        )}
      </form>

      {status.kind === "loading" && <p>Loading your projects…</p>}

      {status.kind === "error" && (
        <div className="flex flex-col gap-2 border border-black p-3">
          <p>{status.message}</p>
          <div>
            <button
              type="button"
              onClick={() => setReloads((count) => count + 1)}
              className="border border-black bg-white px-4 py-1"
            >
              Retry
            </button>
          </div>
        </div>
      )}

      {status.kind === "ready" && projects.length === 0 && (
        <p>No projects yet. Create one above to get started.</p>
      )}

      {status.kind === "ready" && projects.length > 0 && (
        <ul className="flex flex-col gap-2">
          {projects.map((project) => {
            const isActive = project.id === activeId;
            return (
              <li key={project.id}>
                <button
                  type="button"
                  onClick={() => activate(project.id)}
                  aria-current={isActive ? "true" : undefined}
                  className={
                    isActive
                      ? "flex w-full items-center justify-between border-2 border-black bg-black px-3 py-2 text-left text-white"
                      : "flex w-full items-center justify-between border border-black bg-white px-3 py-2 text-left"
                  }
                >
                  <span>{project.name}</span>
                  {isActive && <span className="text-sm">Active</span>}
                </button>
              </li>
            );
          })}
        </ul>
      )}

      {active !== null && (
        <div className="border-t border-black pt-4">
          <h3 className="font-medium">{active.name}</h3>
          <p>Saved papers: none yet</p>
          <p>Analysis readiness: nothing to analyse yet</p>
        </div>
      )}
    </div>
  );
}
