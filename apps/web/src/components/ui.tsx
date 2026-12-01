/**
 * UI primitives in the ac2 pixel style (DESIGN.md). Pages use only these, so the look
 * lives in one place.
 */
import type { ButtonHTMLAttributes, InputHTMLAttributes, ReactNode, TextareaHTMLAttributes } from "react";

/** Pixel panel: stepped border + hard shadow + title bar (DESIGN §6). */
export function Section({
  title,
  description,
  children,
  className = "",
  tone = "panel",
}: {
  title: string;
  description?: string;
  children: ReactNode;
  className?: string;
  tone?: "panel" | "void";
}) {
  return (
    <section className={`px-panel flex flex-col ${tone === "void" ? "!bg-void" : ""} ${className}`} aria-label={title}>
      <h2 className="px-title">{title}</h2>
      <div className="flex flex-1 flex-col gap-3 p-4">
        {description && <p className="text-text-dim">{description}</p>}
        {children}
      </div>
    </section>
  );
}

export function Field({ label, hint, children }: { label: string; hint?: ReactNode; children: ReactNode }) {
  return (
    <label className="block">
      <span className="px-label block text-text-dim">{label}</span>
      <div className="mt-2">{children}</div>
      {hint && <span className="mt-1 block text-text-dim">{hint}</span>}
    </label>
  );
}

const inputClass =
  "w-full max-w-xl bg-void px-2 py-1 text-text placeholder:text-line border-b-4 border-line focus:border-accent focus-visible:outline-none";

export function TextInput(props: InputHTMLAttributes<HTMLInputElement>) {
  return <input {...props} className={`${inputClass} min-h-11 ${props.className ?? ""}`} />;
}

export function TextArea(props: TextareaHTMLAttributes<HTMLTextAreaElement>) {
  return <textarea {...props} className={`${inputClass} min-h-24 resize-y ${props.className ?? ""}`} />;
}

type Variant = "primary" | "secondary" | "danger" | "on-accent";

const VARIANTS: Record<Variant, string> = {
  primary: "bg-accent text-bg px-shadow",
  secondary: "bg-text text-bg px-shadow",
  danger: "bg-danger text-text px-border",
  "on-accent": "bg-bg text-text px-shadow",
};

export function Button({ variant = "primary", className = "", ...props }: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: Variant }) {
  return (
    <button
      type="button"
      {...props}
      className={`min-h-11 px-4 font-pixel text-[10px] uppercase leading-none active:translate-x-1 active:translate-y-1 active:shadow-none disabled:cursor-not-allowed disabled:opacity-50 ${VARIANTS[variant]} ${className}`}
    />
  );
}

/** Pixel checkbox shown as [X] / [ ] (DESIGN §8); a real input underneath. */
export function Checkbox({ label, ...props }: InputHTMLAttributes<HTMLInputElement> & { label: ReactNode }) {
  return (
    <label className="flex min-h-11 cursor-pointer items-center gap-3">
      <input type="checkbox" {...props} className="peer sr-only" />
      <span aria-hidden className="font-pixel text-[12px] text-accent peer-focus-visible:outline-4 peer-focus-visible:outline-accent">
        {props.checked ? "[X]" : "[ ]"}
      </span>
      <span>{label}</span>
    </label>
  );
}

export function Status({ tone, children }: { tone: "ok" | "error" | "neutral" | "accent"; children: ReactNode }) {
  const color = { ok: "text-ok", error: "text-danger-text", neutral: "text-text-dim", accent: "text-accent" }[tone];
  return (
    <span role="status" className={color}>
      {children}
    </span>
  );
}

/** Status word in the pixel font (DESIGN §7). */
export function StatusWord({ word, tone }: { word: string; tone: "ok" | "error" | "neutral" | "accent" }) {
  const color = { ok: "text-ok", error: "text-danger-text", neutral: "text-text-dim", accent: "text-accent" }[tone];
  return <span className={`px-label ${color}`}>{word}</span>;
}
