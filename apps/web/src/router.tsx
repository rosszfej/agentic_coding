import { Navigate, type RouteObject } from "react-router";
import { Layout } from "./components/Layout";
import { SettingsPage } from "./features/settings/SettingsPage";
import { ProjectsPage } from "./features/projects/ProjectsPage";
import { ProjectWorkspace } from "./features/projects/ProjectWorkspace";
import { Placeholder } from "./pages/Placeholder";

/** Route table (SPEC §9.1). Exported separately so tests can mount it in a memory router. */
export const routes: RouteObject[] = [
  {
    element: <Layout />,
    children: [
      { index: true, element: <Navigate to="/projects" replace /> },
      { path: "projects", element: <ProjectsPage /> },
      { path: "projects/:projectId", element: <ProjectWorkspace /> },
      { path: "skills", element: <Placeholder title="Skills" milestone="M5" /> },
      { path: "agents", element: <Placeholder title="Agents" milestone="M5" /> },
      { path: "settings", element: <SettingsPage /> },
      { path: "*", element: <Placeholder title="Not found" milestone="never" /> },
    ],
  },
];
