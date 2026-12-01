import { NavLink, Outlet } from "react-router";
import { useDockerStatus, useSettings } from "../features/settings/api";
import { AgentSprite } from "./pixel/AgentSprite";

const NAV = [
  { to: "/projects", label: "Projects" },
  { to: "/skills", label: "Skills" },
  { to: "/agents", label: "Agents" },
  { to: "/settings", label: "Settings" },
];

/** App bar (DESIGN §8) + page outlet. */
export function Layout() {
  const settings = useSettings();
  const docker = useDockerStatus();
  const exposed = settings.data && !settings.data.server.hostIsLoopback;

  return (
    <div className="flex min-h-screen flex-col">
      {exposed && (
        <div role="alert" className="bg-danger px-4 py-2 text-text">
          ac2 is listening on {settings.data.server.host}, which is not a loopback address. There is no login: anyone who can
          reach this port controls ac2 and your credentials.
        </div>
      )}
      <header className="flex flex-wrap items-center gap-6 border-b-8 border-void bg-panel-2 px-4 py-2">
        <div className="flex items-center gap-3">
          <AgentSprite agent="orchestrator" size={48} decorative />
          <span className="font-pixel text-[24px] [text-shadow:4px_4px_0_var(--void)]">AC2</span>
        </div>
        <nav aria-label="Main" className="flex flex-wrap gap-2">
          {NAV.map((n) => (
            <NavLink
              key={n.to}
              to={n.to}
              className={({ isActive }) =>
                `flex min-h-11 items-center px-3 font-pixel text-[10px] uppercase ${isActive ? "bg-accent text-bg" : "text-text hover:text-accent"}`
              }
            >
              {n.label}
            </NavLink>
          ))}
        </nav>
        <span className="ml-auto px-label text-text-dim">
          Docker{" "}
          {docker.data ? (
            docker.data.available ? (
              <span className="text-ok">UP</span>
            ) : (
              <span className="text-danger-text">DOWN</span>
            )
          ) : (
            "…"
          )}
        </span>
      </header>
      <main className="flex-1 p-4 md:p-7">
        <Outlet />
      </main>
    </div>
  );
}
