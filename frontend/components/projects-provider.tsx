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
  SERVICE_DOWN,
  SIGN_IN_FAILED,
  UNREADABLE,
  useBearer,
  wasAborted,
  withTimeout,
} from "@/lib/paper-api";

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

type Status = "loading" | "ready" | "error";

type ProjectsValue = {
  status: Status;
  error: string | null;
  projects: Project[];
  activeId: string | null;
  active: Project | null;
  setActive: (projectId: string) => void;
  createProject: (name: string) => Promise<CreateOutcome>;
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

function unreachable(): string {
  return `Could not reach the server at ${API}. Is the backend running?`;
}

function messageFor(statusCode: number, action: "load" | "save"): string {
  if (statusCode === 422) {
    return `That project name was not accepted. Use 1 to ${MAX_PROJECT_NAME} characters with no line breaks.`;
  }
  if (statusCode === 401) return SIGN_IN_FAILED;
  if (statusCode === 503) return SERVICE_DOWN;
  return action === "load"
    ? `Something went wrong loading your projects (HTTP ${statusCode}).`
    : `Something went wrong creating the project (HTTP ${statusCode}).`;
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
    return { error: unreachable() };
  }
  if (signal.aborted) return null;
  if (!response.ok) return { error: messageFor(response.status, "load") };

  try {
    return { rows: (await response.json()) as Project[] };
  } catch {
    return signal.aborted ? null : { error: UNREADABLE };
  }
}

async function postProject(
  name: string,
  bearer: Bearer,
  signal: AbortSignal,
): Promise<CreateOutcome> {
  const token = await bearer();
  if (signal.aborted) return null;
  if (!token) return { error: SIGN_IN_FAILED };

  let response: Response;
  try {
    response = await fetch(`${API}/api/v1/projects`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ name }),
      signal,
    });
  } catch (caught) {
    if (wasAborted(caught, signal)) return null;
    return { error: unreachable() };
  }
  if (signal.aborted) return null;
  if (!response.ok) return { error: messageFor(response.status, "save") };

  try {
    return { project: (await response.json()) as Project };
  } catch {
    if (signal.aborted) return null;
    return {
      error: "The project may have been created, but the reply was unreadable.",
    };
  }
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

  // A project being created belongs to the user who asked for it.
  useEffect(() => {
    const creates = createAbort;
    return () => creates.current?.abort();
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
      const outcome = await postProject(trimmed, bearer, controller.signal);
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
      reload,
    };
  }, [mine, setActive, createProject, reload]);

  return (
    <ProjectsContext.Provider value={value}>
      {children}
    </ProjectsContext.Provider>
  );
}
