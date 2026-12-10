"use client";

import { useEffect, useId, useRef, useState } from "react";
import {
  MAX_PROJECT_NAME,
  useProjects,
  type Project,
} from "@/components/projects-provider";
import { Button } from "@/components/ui/button";
import { inputClass, labelClass } from "@/components/ui/field";
import { Notice } from "@/components/ui/notice";
import { moveFocus } from "@/lib/focus";

const FOLDER =
  "M3 6a2 2 0 0 1 2-2h4l2 3h8a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z";
const CHEVRON = "m6 9 6 6 6-6";
const CHECK = "m5 12 5 5 9-10";
const DOTS = "M5 12h.01M12 12h.01M19 12h.01";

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
export function ProjectCreateForm({
  onCreated,
  // Secondary in the project popover; primary where it is the page's
  // only action, as on the Library's first-project card.
  variant = "primary",
}: {
  onCreated?: () => void;
  variant?: "primary" | "secondary";
}) {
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
        <Button type="submit" variant={variant} disabled={creating}>
          {creating ? "Creating…" : "Create"}
        </Button>
      </div>
      {error !== null && <Notice tone="danger" message={error} />}
    </form>
  );
}

type RowMode = "closed" | "menu" | "rename" | "delete";

/** One project in the list, with its Rename and Delete actions. */
function ProjectRow({
  project,
  isActive,
  onChoose,
  onDeleted,
}: {
  project: Project;
  isActive: boolean;
  onChoose: () => void;
  onDeleted: () => void;
}) {
  const { renameProject, deleteProject } = useProjects();
  const [mode, setMode] = useState<RowMode>("closed");
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const row = useRef<HTMLLIElement | null>(null);
  const more = useRef<HTMLButtonElement | null>(null);
  const nameBox = useRef<HTMLInputElement | null>(null);
  const keep = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    if (mode === "rename") {
      nameBox.current?.focus();
      nameBox.current?.select();
    }
    if (mode === "delete") keep.current?.focus();
  }, [mode]);

  function show(next: RowMode) {
    setMode(next);
    setError(null);
  }

  function dismiss() {
    show("closed");
    moveFocus(more.current, row.current);
  }

  async function rename() {
    setBusy(true);
    setError(null);
    const outcome = await renameProject(project.id, name);
    setBusy(false);
    if (outcome === null) return;
    if ("error" in outcome) {
      setError(outcome.error);
      return;
    }
    dismiss();
  }

  async function remove() {
    setBusy(true);
    setError(null);
    const outcome = await deleteProject(project.id);
    setBusy(false);
    if (outcome === null) return;
    if ("error" in outcome) {
      setError(outcome.error);
      return;
    }
    onDeleted();
  }

  return (
    <li
      ref={row}
      onKeyDown={(event) => {
        if (event.key !== "Escape" || mode === "closed") return;
        // Marks it as dealt with, so the panel itself stays open.
        event.preventDefault();
        if (!busy) dismiss();
      }}
    >
      <div className="flex items-center gap-1">
        <button
          type="button"
          aria-current={isActive ? "true" : undefined}
          onClick={onChoose}
          className={`flex min-h-11 min-w-0 flex-1 cursor-pointer items-center justify-between gap-2 rounded-lg px-3 py-2 text-left text-ink transition-colors duration-150 ${
            isActive ? "bg-tint/40 font-semibold" : "hover:bg-page"
          }`}
        >
          <span className="min-w-0 break-words">{project.name}</span>
          {isActive && <Icon path={CHECK} className="text-primary" />}
        </button>
        <button
          ref={more}
          type="button"
          aria-label={`More actions for ${project.name}`}
          aria-expanded={mode !== "closed"}
          // Never disabled, so the keyboard can always come back to it.
          onClick={() => {
            if (!busy) show(mode === "closed" ? "menu" : "closed");
          }}
          className="flex size-11 shrink-0 cursor-pointer items-center justify-center rounded-lg text-muted opacity-100 hover:bg-page"
        >
          {/* Thicker than the other icons, or the dots are too small to see. */}
          <Icon path={DOTS} className="stroke-4" />
        </button>
      </div>

      {mode === "menu" && (
        <div className="flex gap-2 px-3 py-2">
          <Button
            size="sm"
            onClick={() => {
              setName(project.name);
              show("rename");
            }}
          >
            Rename
          </Button>
          <Button size="sm" onClick={() => show("delete")}>
            Delete
          </Button>
        </div>
      )}

      {mode === "rename" && (
        <form
          className="flex flex-col gap-2 px-3 py-2"
          onSubmit={(event) => {
            event.preventDefault();
            if (!busy) void rename();
          }}
        >
          <input
            ref={nameBox}
            type="text"
            aria-label={`New name for ${project.name}`}
            value={name}
            maxLength={MAX_PROJECT_NAME}
            onChange={(event) => {
              setName(event.target.value);
              setError(null);
            }}
            className={inputClass}
          />
          <div className="flex gap-2">
            <Button type="submit" variant="primary" size="sm" disabled={busy}>
              {busy ? "Saving…" : "Save"}
            </Button>
            <Button size="sm" onClick={dismiss} disabled={busy}>
              Cancel
            </Button>
          </div>
        </form>
      )}

      {mode === "delete" && (
        <Notice
          tone="warning"
          className="my-2"
          message={
            <p className="break-words">
              Delete “{project.name}” and everything in it? Its saved papers,
              PDFs and summaries are removed. This cannot be undone.
            </p>
          }
          action={
            <div className="flex flex-wrap gap-2">
              <Button
                variant="danger"
                size="sm"
                onClick={() => void remove()}
                disabled={busy}
              >
                {busy ? "Deleting…" : "Yes, delete project"}
              </Button>
              <Button ref={keep} size="sm" onClick={dismiss} disabled={busy}>
                Keep it
              </Button>
            </div>
          }
        />
      )}

      {error !== null && (
        <Notice tone="danger" message={error} className="my-2" />
      )}
    </li>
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

  // A project can finish being created or deleted after the panel was
  // closed, when the reader may already be typing somewhere else.
  function closeAfterWrite() {
    setOpen(false);
    moveFocus(trigger.current, wrapper.current);
  }

  useEffect(() => {
    if (!open) return;

    function onKeyDown(event: KeyboardEvent) {
      // A row that closed its own form has already dealt with the key.
      if (event.key !== "Escape" || event.defaultPrevented) return;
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
    <div
      ref={wrapper}
      className="relative min-w-0"
      onBlur={(event) => {
        // Tabbing out closes the panel and leaves the keyboard where it
        // went. With no target, focus has not gone anywhere on the page.
        const next = event.relatedTarget;
        if (next !== null && !event.currentTarget.contains(next)) {
          setOpen(false);
        }
      }}
    >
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
        {/* Points up while the list is open. */}
        <Icon
          path={CHEVRON}
          className={`text-muted transition-transform duration-150 ${
            open ? "rotate-180" : ""
          }`}
        />
      </button>

      {/* Always present, so aria-controls has something to point at. */}
      <div
        id={panelId}
        hidden={!open}
        // Opens with a small pop from its top-left corner. The animation
        // replays each time `hidden` comes off; closing hides it at once.
        className="app-pop absolute top-full left-0 z-40 mt-2 max-h-[calc(100dvh-5rem)] w-80 max-w-[90vw] origin-top-left overflow-y-auto rounded-xl border border-line bg-card p-3 shadow-lg"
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
                  {projects.map((project) => (
                    <ProjectRow
                      key={project.id}
                      project={project}
                      isActive={project.id === activeId}
                      onChoose={() => {
                        setActive(project.id);
                        close();
                      }}
                      onDeleted={closeAfterWrite}
                    />
                  ))}
                </ul>
              </div>
            )}
            <div className="p-1">
              <p className="mb-2 text-sm font-medium text-muted">New project</p>
              <ProjectCreateForm onCreated={closeAfterWrite} variant="secondary" />
            </div>
          </>
        )}
      </div>
    </div>
  );
}
