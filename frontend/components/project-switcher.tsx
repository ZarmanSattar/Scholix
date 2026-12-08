"use client";

import { useEffect, useId, useRef, useState } from "react";
import { MAX_PROJECT_NAME, useProjects } from "@/components/projects-provider";
import { Button } from "@/components/ui/button";
import { inputClass, labelClass } from "@/components/ui/field";
import { Notice } from "@/components/ui/notice";

const FOLDER =
  "M3 6a2 2 0 0 1 2-2h4l2 3h8a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z";
const CHEVRON = "m6 9 6 6 6-6";
const CHECK = "m5 12 5 5 9-10";

function Icon({ path, className = "" }: { path: string; className?: string }) {
  return (
    <svg
      aria-hidden="true"
      width="18"
      height="18"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      className={`shrink-0 ${className}`}
    >
      <path d={path} />
    </svg>
  );
}

/** Creates a project. Also used by the Library's first-project card. */
export function ProjectCreateForm({ onCreated }: { onCreated?: () => void }) {
  const { createProject } = useProjects();
  const [name, setName] = useState("");
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit() {
    setCreating(true);
    setError(null);
    const outcome = await createProject(name);
    setCreating(false);
    if (outcome === null) return;
    if ("error" in outcome) {
      setError(outcome.error);
      return;
    }
    setName("");
    onCreated?.();
  }

  return (
    <form
      className="flex flex-col gap-3"
      onSubmit={(event) => {
        event.preventDefault();
        if (!creating) void submit();
      }}
    >
      <label className="flex flex-col gap-1.5">
        <span className={labelClass}>New project name</span>
        <input
          type="text"
          value={name}
          maxLength={MAX_PROJECT_NAME}
          onChange={(event) => {
            setName(event.target.value);
            setError(null);
          }}
          className={inputClass}
        />
      </label>
      <div>
        <Button type="submit" variant="primary" disabled={creating}>
          {creating ? "Creating…" : "Create"}
        </Button>
      </div>
      {error !== null && <Notice tone="danger" message={error} />}
    </form>
  );
}

export default function ProjectSwitcher() {
  const { status, error, projects, activeId, active, setActive, reload } =
    useProjects();

  const [open, setOpen] = useState(false);
  const panelId = useId();
  const wrapper = useRef<HTMLDivElement | null>(null);
  const trigger = useRef<HTMLButtonElement | null>(null);

  function close() {
    setOpen(false);
    trigger.current?.focus();
  }

  // A project can finish being created after the panel was closed, when
  // the reader may already be typing somewhere else.
  function closeAfterCreate() {
    setOpen(false);
    if (wrapper.current?.contains(document.activeElement)) {
      trigger.current?.focus();
    }
  }

  useEffect(() => {
    if (!open) return;

    function onKeyDown(event: KeyboardEvent) {
      if (event.key !== "Escape") return;
      setOpen(false);
      trigger.current?.focus();
    }

    function onClick(event: MouseEvent) {
      if (wrapper.current?.contains(event.target as Node)) return;
      setOpen(false);
      // Focus comes back here unless the click put it somewhere useful,
      // such as a text box the reader is about to type in.
      const focused = document.activeElement;
      if (
        focused === null ||
        focused === document.body ||
        wrapper.current?.contains(focused)
      ) {
        trigger.current?.focus();
      }
    }

    document.addEventListener("keydown", onKeyDown);
    // Capture, so a handler that stops the click cannot hide it from us.
    document.addEventListener("click", onClick, true);
    return () => {
      document.removeEventListener("keydown", onKeyDown);
      document.removeEventListener("click", onClick, true);
    };
  }, [open]);

  const empty = status === "ready" && projects.length === 0;

  return (
    <div ref={wrapper} className="relative min-w-0">
      <button
        ref={trigger}
        type="button"
        aria-expanded={open}
        aria-controls={panelId}
        onClick={() => setOpen((value) => !value)}
        className="flex min-h-11 max-w-full cursor-pointer items-center gap-2 rounded-lg border border-line px-3 text-left text-ink hover:bg-page md:max-w-sm"
      >
        <Icon path={FOLDER} className="text-primary" />
        {status === "loading" && (
          <span className="truncate text-muted">Loading projects…</span>
        )}
        {status === "error" && (
          <span className="truncate">Projects unavailable</span>
        )}
        {empty && (
          <span className="truncate font-semibold">
            Create your first project
          </span>
        )}
        {status === "ready" && !empty && (
          <>
            <span className="text-muted">Project</span>
            <span className="truncate font-semibold">{active?.name}</span>
          </>
        )}
        <Icon path={CHEVRON} className="text-muted" />
      </button>

      {/* Always present, so aria-controls has something to point at. */}
      <div
        id={panelId}
        hidden={!open}
        className="absolute top-full left-0 z-40 mt-2 w-80 max-w-[90vw] rounded-xl border border-line bg-card p-3 shadow-lg"
      >
        {open && status === "loading" && (
          <p role="status" className="text-muted">
            Loading projects…
          </p>
        )}

        {open && status === "error" && (
          <Notice
            tone="danger"
            message={error}
            action={
              <Button size="sm" onClick={reload}>
                Retry
              </Button>
            }
          />
        )}

        {open && status === "ready" && (
          <>
            {!empty && (
              <div className="mb-3 border-b border-line pb-3">
                <ul className="flex max-h-64 flex-col gap-1 overflow-y-auto p-1">
                  {projects.map((project) => {
                    const isActive = project.id === activeId;
                    return (
                      <li key={project.id}>
                        <button
                          type="button"
                          aria-current={isActive ? "true" : undefined}
                          onClick={() => {
                            setActive(project.id);
                            close();
                          }}
                          className={`flex min-h-11 w-full cursor-pointer items-center justify-between gap-2 rounded-lg px-3 py-2 text-left text-ink hover:bg-page ${
                            isActive ? "font-semibold" : ""
                          }`}
                        >
                          <span className="min-w-0 break-words">
                            {project.name}
                          </span>
                          {isActive && (
                            <Icon path={CHECK} className="text-primary" />
                          )}
                        </button>
                      </li>
                    );
                  })}
                </ul>
              </div>
            )}
            <div className="p-1">
              <p className="mb-2 font-semibold text-ink">New project</p>
              <ProjectCreateForm onCreated={closeAfterCreate} />
            </div>
          </>
        )}
      </div>
    </div>
  );
}
