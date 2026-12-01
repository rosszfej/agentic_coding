/**
 * Minimal, unstyled-ish primitives. Visual design lands later (separate design spec);
 * pages use only these so restyling is a change in one place.
 */
import type { ButtonHTMLAttributes, InputHTMLAttributes, ReactNode } from "react";

export function Section({ title, description, children }: { title: string; description?: string; children: ReactNode }) {
  return (
    <section className="rounded border border-neutral-300 p-4 dark:border-neutral-700">
      <h2 className="text-lg font-semibold">{title}</h2>
      {description && <p className="mt-1 text-sm text-neutral-600 dark:text-neutral-400">{description}</p>}
      <div className="mt-4 space-y-3">{children}</div>
    </section>
  );
}

export function Field({ label, hint, children }: { label: string; hint?: ReactNode; children: ReactNode }) {
  return (
    <label className="block">
      <span className="block text-sm font-medium">{label}</span>
      <div className="mt-1">{children}</div>
      {hint && <span className="mt-1 block text-xs text-neutral-500">{hint}</span>}
    </label>
  );
}

export function TextInput(props: InputHTMLAttributes<HTMLInputElement>) {
  return (
    <input
      {...props}
      className="w-full max-w-md rounded border border-neutral-300 bg-transparent px-2 py-1 dark:border-neutral-700"
    />
  );
}

export function Button({ variant = "primary", ...props }: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: "primary" | "secondary" }) {
  const base = "rounded px-3 py-1.5 text-sm font-medium disabled:opacity-50";
  const styles =
    variant === "primary"
      ? "bg-neutral-900 text-white dark:bg-neutral-100 dark:text-neutral-900"
      : "border border-neutral-300 dark:border-neutral-700";
  return <button type="button" {...props} className={`${base} ${styles}`} />;
}

export function Status({ tone, children }: { tone: "ok" | "error" | "neutral"; children: ReactNode }) {
  const color = tone === "ok" ? "text-green-700 dark:text-green-400" : tone === "error" ? "text-red-700 dark:text-red-400" : "text-neutral-600";
  return (
    <span role="status" className={`text-sm ${color}`}>
      {children}
    </span>
  );
}
