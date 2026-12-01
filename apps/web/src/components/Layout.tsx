import { NavLink, Outlet } from "react-router";
import { useSettings } from "../features/settings/api";

const NAV = [
  { to: "/projects", label: "Projects" },
  { to: "/skills", label: "Skills" },
  { to: "/agents", label: "Agents" },
  { to: "/settings", label: "Settings" },
];

export function Layout() {
  const settings = useSettings();
  const exposed = settings.data && !settings.data.server.hostIsLoopback;

  return (
    <div className="flex min-h-screen flex-col bg-white text-neutral-900 dark:bg-neutral-950 dark:text-neutral-100">
      {exposed && (
        <div role="alert" className="bg-red-700 px-4 py-2 text-sm text-white">
          ac2 is listening on {settings.data.server.host}, which is not a loopback address. There is no login: anyone who
          can reach this port controls ac2 and your credentials.
        </div>
      )}
      <header className="flex items-center gap-6 border-b border-neutral-200 px-4 py-2 dark:border-neutral-800">
        <span className="font-semibold">ac2</span>
        <nav className="flex gap-4 text-sm">
          {NAV.map((n) => (
            <NavLink key={n.to} to={n.to} className={({ isActive }) => (isActive ? "font-semibold underline" : "")}>
              {n.label}
            </NavLink>
          ))}
        </nav>
      </header>
      <main className="flex-1 p-4">
        <Outlet />
      </main>
    </div>
  );
}
