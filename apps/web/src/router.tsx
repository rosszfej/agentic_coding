import { Navigate, type RouteObject } from "react-router";
import { Layout } from "./components/Layout";
import { AgentsPage } from "./features/agents/AgentsPage";
import { SettingsPage } from "./features/settings/SettingsPage";
import { SkillsPage } from "./features/skills/SkillsPage";
import { ProjectsPage } from "./features/projects/ProjectsPage";
import { ProjectWorkspace } from "./features/projects/ProjectWorkspace";
import { NotFound } from "./pages/NotFound";

/** Route table (SPEC §9.1). Exported separately so tests can mount it in a memory router. */
export const routes: RouteObject[] = [
  {
    element: <Layout />,
    children: [
      { index: true, element: <Navigate to="/projects" replace /> },
      { path: "projects", element: <ProjectsPage /> },
      { path: "projects/:projectId", element: <ProjectWorkspace /> },
      { path: "skills", element: <SkillsPage /> },
      { path: "agents", element: <AgentsPage /> },
      { path: "settings", element: <SettingsPage /> },
      { path: "*", element: <NotFound /> },
    ],
  },
];
