import { parse as parseYaml } from "yaml";
import { z } from "zod";
import { AgentId, SkillKind } from "@ac2/shared";

/** Frontmatter accepted by ac2 (SPEC §6.1, validation rules §6.3). */
export const SkillFrontmatter = z
  .object({
    name: z
      .string()
      .regex(/^[a-z0-9]+(-[a-z0-9]+)*$/, "name must be kebab-case")
      .max(64),
    description: z.string().min(1).max(1024),
    "ac2-kind": SkillKind.default("library"),
    "ac2-agent": AgentId.optional(),
  })
  .loose()
  .refine((fm) => fm["ac2-kind"] !== "role" || fm["ac2-agent"] !== undefined, {
    message: "role skills must set ac2-agent",
    path: ["ac2-agent"],
  });
export type SkillFrontmatter = z.infer<typeof SkillFrontmatter>;

export interface ParsedSkill {
  frontmatter: SkillFrontmatter;
  body: string;
}

export class SkillParseError extends Error {
  constructor(
    message: string,
    readonly issues: string[] = [],
  ) {
    super(message);
    this.name = "SkillParseError";
  }
}

const FRONTMATTER_RE = /^﻿?---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/;

/** Parses and validates a SKILL.md document. Throws SkillParseError with readable issues. */
export function parseSkill(content: string): ParsedSkill {
  const match = FRONTMATTER_RE.exec(content);
  if (!match) throw new SkillParseError("SKILL.md must start with a YAML frontmatter block (---)");
  const [, yamlText = "", body = ""] = match;

  let raw: unknown;
  try {
    raw = parseYaml(yamlText);
  } catch (err) {
    throw new SkillParseError(`frontmatter is not valid YAML: ${(err as Error).message}`);
  }

  const fm = SkillFrontmatter.safeParse(raw ?? {});
  if (!fm.success) {
    throw new SkillParseError(
      "invalid frontmatter",
      fm.error.issues.map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`),
    );
  }
  if (body.trim().length === 0) throw new SkillParseError("skill body must not be empty");

  return { frontmatter: fm.data, body };
}
