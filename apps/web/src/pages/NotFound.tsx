import { Link } from "react-router";

export function NotFound() {
  return (
    <div>
      <h1 className="font-pixel text-[16px] uppercase">Not found</h1>
      <p className="mt-4 text-text-dim">
        There is nothing here. <Link to="/projects" className="text-accent underline">Back to projects</Link>
      </p>
    </div>
  );
}
