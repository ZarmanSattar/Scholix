"use client";

/**
 * The reader's projects and which one they are working in, shared by the
 * top bar and every page.
 */

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useAuth } from "@clerk/nextjs";
import {
  ACTIVE_PROJECT_EVENT,
  activeProjectKey,
  resolveActiveProject,
  writeActiveProjectId,
  type ActiveProjectDetail,
} from "@/lib/active-project";
import {
  problemFrom,
  SERVICE_DOWN,
  SIGN_IN_FAILED,
  SOMETHING_WRONG,
  UNREACHABLE,
  UNREADABLE,
  useBearer,
  wasAborted,
  withTimeout,
} from "@/lib/paper-api";
import { clearLastSearch } from "@/lib/search-prefs";

const API = process.env.NEXT_PUBLIC_API_URL ?? "http://127.0.0.1:8000";

export type Project = {
  id: string;
  name: string;
  created_at: string;
};

export const MAX_PROJECT_NAME = 200;
const EMPTY_NAME = "Project name cannot be empty.";

/** Null means the attempt was dropped, for example on sign-out. */
export type CreateOutcome = { project: Project } | { error: string } | null;
export type DeleteOutcome = { deleted: true } | { error: string } | null;

type Status = "loading" | "ready" | "error";

type ProjectsValue = {
  status: Status;
  error: string | null;
  projects: Project[];
  activeId: string | null;
  active: Project | null;
  setActive: (projectId: string) => void;
  createProject: (name: string) => Promise<CreateOutcome>;
  renameProject: (projectId: string, name: string) => Promise<CreateOutcome>;
  deleteProject: (projectId: string) => Promise<DeleteOutcome>;
  reload: () => void;
};

// Carries the user it belongs to, so nothing here is ever shown to, or
// changed for, anyone else.
type Held = {
  userId: string;
  status: Status;
  error: string | null;
  projects: Project[];
  activeId: string | null;
};

const NO_PROJECTS: Project[] = [];

const ProjectsContext = createContext<ProjectsValue | null>(null);

export function useProjects(): ProjectsValue {
  const value = useContext(ProjectsContext);
  if (value === null) {
    throw new Error("useProjects must be used inside ProjectsProvider.");
  }
  return value;
}

function messageFor(statusCode: number): string {
  if (statusCode === 422) {
    return `That project name was not accepted. Use 1 to ${MAX_PROJECT_NAME} characters with no line breaks.`;
  }
  if (statusCode === 401) return SIGN_IN_FAILED;
  if (statusCode === 503) return SERVICE_DOWN;
  if (statusCode === 404) {
    return "That project could not be found. It may have been removed.";
  }
  return SOMETHING_WRONG;
}

type Bearer = () => Promise<string | null>;

async function fetchProjects(
  bearer: Bearer,
  signal: AbortSignal,
): Promise<{ rows: Project[] } | { error: string } | null> {
  const token = await bearer();
  if (signal.aborted) return null;
  if (!token) return { error: SIGN_IN_FAILED };

  let response: Response;
  try {
    response = await fetch(`${API}/api/v1/projects`, {
      method: "GET",
      headers: { Authorization: `Bearer ${token}` },
      signal,
    });
  } catch (caught) {
    if (wasAborted(caught, signal)) return null;
    return { error: UNREACHABLE };
  }
  if (signal.aborted) return null;
  if (!response.ok) return { error: messageFor(response.status) };

  try {
    return { rows: (await response.json()) as Project[] };
  } catch {
    return signal.aborted ? null : { error: UNREADABLE };
  }
}

/** Create a project, or rename the one given. */
async function sendProject(
  projectId: string | null,
  name: string,
  bearer: Bearer,
  signal: AbortSignal,
): Promise<CreateOutcome> {
  const token = await bearer();
  if (signal.aborted) return null;
  if (!token) return { error: SIGN_IN_FAILED };

  let response: Response;
  try {
    response = await fetch(
      projectId === null
        ? `${API}/api/v1/projects`
        : `${API}/api/v1/projects/${projectId}`,
      {
        method: projectId === null ? "POST" : "PATCH",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ name }),
        signal,
      },
    );
  } catch (caught) {
    if (wasAborted(caught, signal)) return null;
    return { error: UNREACHABLE };
  }
  if (signal.aborted) return null;
  if (!response.ok) return { error: messageFor(response.status) };

  try {
    return { project: (await response.json()) as Project };
  } catch {
    if (signal.aborted) return null;
    return {
      error: `The project may have been ${
        projectId === null ? "created" : "renamed"
      }, but the reply was unreadable.`,
    };
  }
}

async function removeProject(
  projectId: string,
  bearer: Bearer,
  signal: AbortSignal,
): Promise<DeleteOutcome> {
  const token = await bearer();
  if (signal.aborted) return null;
  if (!token) return { error: SIGN_IN_FAILED };

  let response: Response;
  try {
    response = await fetch(`${API}/api/v1/projects/${projectId}`, {
      method: "DELETE",
      headers: { Authorization: `Bearer ${token}` },
      signal,
    });
  } catch (caught) {
    if (wasAborted(caught, signal)) return null;
    return { error: UNREACHABLE };
  }
  if (signal.aborted) return null;

  // A project that is already gone is simply gone.
  if (response.ok || response.status === 404) return { deleted: true };

  // A 409 says in the server's own words what is still running.
  const refused = await problemFrom(response);
  return signal.aborted ? null : { error: refused.message };
}

export default function ProjectsProvider({
  children,
}: {
  children: React.ReactNode;
}) {
  const { isLoaded, isSignedIn, userId } = useAuth();
  const bearer = useBearer();

  const [held, setHeld] = useState<Held | null>(null);
  const [reloads, setReloads] = useState(0);

  // The same value as `held`, readable at once by event handlers.
  const latest = useRef<Held | null>(null);
  const createAbort = useRef<AbortController | null>(null);
  // Renames and deletes still under way.
  const changes = useRef(new Set<AbortController>());

  const commit = useCallback((next: Held) => {
    latest.current = next;
    setHeld(next);
  }, []);

  useEffect(() => {
    if (!isLoaded || !isSignedIn || !userId) return;

    const controller = new AbortController();

    async function load(owner: string) {
      const outcome = await withTimeout(controller.signal, (signal) =>
        fetchProjects(bearer, signal),
      );
      if (outcome === null || controller.signal.aborted) return;

      const before = latest.current?.userId === owner ? latest.current : null;

      if ("error" in outcome) {
        // A background refresh that fails leaves the working list alone.
        if (before?.status === "ready") return;
        commit({
          userId: owner,
          status: "error",
          error: outcome.error,
          projects: [],
          activeId: null,
        });
        return;
      }

      // Held before choosing, because choosing can announce a project and
      // the listener below has to recognise it.
      const ready: Held = {
        userId: owner,
        status: "ready",
        error: null,
        projects: outcome.rows,
        activeId: before?.activeId ?? null,
      };
      commit(ready);
      const activeId = resolveActiveProject(
        owner,
        outcome.rows.map((project) => project.id),
      );
      commit({ ...ready, activeId });
    }

    void load(userId);
    return () => controller.abort();
  }, [isLoaded, isSignedIn, userId, bearer, reloads, commit]);

  // A project being written belongs to the user who asked for it.
  useEffect(() => {
    const creates = createAbort;
    const running = changes.current;
    return () => {
      creates.current?.abort();
      for (const controller of running) controller.abort();
    };
  }, [userId]);

  // Follow choices made elsewhere: the Search page, and other tabs.
  useEffect(() => {
    if (!userId) return;
    const owner = userId;

    function follow(projectId: string) {
      const now = latest.current;
      // While loading, the stored choice is read when the list arrives.
      if (now === null || now.userId !== owner || now.status !== "ready") {
        return;
      }
      if (now.activeId === projectId) return;
      if (now.projects.some((project) => project.id === projectId)) {
        commit({ ...now, activeId: projectId });
        return;
      }
      // Created in another tab: read the list again in the background.
      setReloads((count) => count + 1);
    }

    function onChosen(event: Event) {
      const detail = (event as CustomEvent<ActiveProjectDetail>).detail;
      if (detail?.userId === owner) follow(detail.projectId);
    }

    function onStorage(event: StorageEvent) {
      if (event.key === activeProjectKey(owner) && event.newValue !== null) {
        follow(event.newValue);
      }
    }

    window.addEventListener(ACTIVE_PROJECT_EVENT, onChosen);
    window.addEventListener("storage", onStorage);
    return () => {
      window.removeEventListener(ACTIVE_PROJECT_EVENT, onChosen);
      window.removeEventListener("storage", onStorage);
    };
  }, [userId, commit]);

  const setActive = useCallback(
    (projectId: string) => {
      const now = latest.current;
      if (!userId || now === null || now.userId !== userId) return;
      if (!now.projects.some((project) => project.id === projectId)) return;
      commit({ ...now, activeId: projectId });
      writeActiveProjectId(userId, projectId);
    },
    [userId, commit],
  );

  const createProject = useCallback(
    async (name: string): Promise<CreateOutcome> => {
      const trimmed = name.trim();
      if (trimmed === "") return { error: EMPTY_NAME };
      if (!userId) return { error: SIGN_IN_FAILED };

      createAbort.current?.abort();
      const controller = new AbortController();
      createAbort.current = controller;

      // No time limit: giving up on a project the server still creates
      // would invite a second try, and so a duplicate.
      const outcome = await sendProject(
        null,
        trimmed,
        bearer,
        controller.signal,
      );
      if (outcome === null || controller.signal.aborted) return null;
      if ("error" in outcome) return outcome;

      const { project } = outcome;
      const now = latest.current;
      commit({
        userId,
        status: "ready",
        error: null,
        // Newest first, matching the order the server returns.
        projects: [project, ...(now?.userId === userId ? now.projects : [])],
        activeId: project.id,
      });
      writeActiveProjectId(userId, project.id);
      return outcome;
    },
    [userId, bearer, commit],
  );

  /** Run a rename or a delete, with no time limit for the same reason. */
  const change = useCallback(
    async <T,>(run: (signal: AbortSignal) => Promise<T>): Promise<T | null> => {
      const controller = new AbortController();
      changes.current.add(controller);
      try {
        const outcome = await run(controller.signal);
        return controller.signal.aborted ? null : outcome;
      } finally {
        changes.current.delete(controller);
      }
    },
    [],
  );

  const renameProject = useCallback(
    async (projectId: string, name: string): Promise<CreateOutcome> => {
      const trimmed = name.trim();
      if (trimmed === "") return { error: EMPTY_NAME };
      if (!userId) return { error: SIGN_IN_FAILED };

      const outcome = await change((signal) =>
        sendProject(projectId, trimmed, bearer, signal),
      );
      if (outcome === null || "error" in outcome) return outcome;

      const now = latest.current;
      if (now !== null && now.userId === userId) {
        commit({
          ...now,
          projects: now.projects.map((project) =>
            project.id === projectId ? outcome.project : project,
          ),
        });
      }
      return outcome;
    },
    [userId, bearer, change, commit],
  );

  const deleteProject = useCallback(
    async (projectId: string): Promise<DeleteOutcome> => {
      if (!userId) return { error: SIGN_IN_FAILED };

      const outcome = await change((signal) =>
        removeProject(projectId, bearer, signal),
      );
      if (outcome === null || "error" in outcome) return outcome;

      clearLastSearch(userId, projectId);
      const now = latest.current;
      if (now !== null && now.userId === userId) {
        const projects = now.projects.filter(
          (project) => project.id !== projectId,
        );
        // The list is newest first, so the first one left is the newest.
        const activeId =
          now.activeId === projectId ? (projects[0]?.id ?? null) : now.activeId;
        commit({ ...now, projects, activeId });
        if (activeId !== null && activeId !== now.activeId) {
          writeActiveProjectId(userId, activeId);
        }
      }
      return outcome;
    },
    [userId, bearer, change, commit],
  );

  const reload = useCallback(() => {
    if (!userId) return;
    commit({
      userId,
      status: "loading",
      error: null,
      projects: [],
      activeId: null,
    });
    setReloads((count) => count + 1);
  }, [userId, commit]);

  const mine = held !== null && held.userId === userId ? held : null;

  const value = useMemo<ProjectsValue>(() => {
    const projects = mine?.projects ?? NO_PROJECTS;
    const activeId = mine?.activeId ?? null;
    return {
      status: mine?.status ?? "loading",
      error: mine?.error ?? null,
      projects,
      activeId,
      active: projects.find((project) => project.id === activeId) ?? null,
      setActive,
      createProject,
      renameProject,
      deleteProject,
      reload,
    };
  }, [mine, setActive, createProject, renameProject, deleteProject, reload]);

  return (
    <ProjectsContext.Provider value={value}>
      {children}
    </ProjectsContext.Provider>
  );
}
