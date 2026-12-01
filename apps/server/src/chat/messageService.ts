import { randomUUID } from "node:crypto";
import { asc, eq } from "drizzle-orm";
import type { ChatMessage, MessageRole } from "@ac2/shared";
import type { Db } from "../db/client.js";
import { messages } from "../db/schema.js";
import type { EventBus } from "../events/eventBus.js";

/** Chat history (persisted first, then broadcast, so a reload never misses a message). */
export class MessageService {
  constructor(
    private readonly db: Db,
    private readonly events: EventBus,
  ) {}

  add(projectId: string, role: MessageRole, content: string): ChatMessage {
    const id = randomUUID();
    const createdAt = new Date().toISOString();
    this.db.insert(messages).values({ id, projectId, role, content, createdAt }).run();
    const msg: ChatMessage = { id, projectId, role, content, createdAt };
    this.events.publish("chat.message", projectId, msg);
    return msg;
  }

  list(projectId: string): ChatMessage[] {
    return this.db
      .select()
      .from(messages)
      .where(eq(messages.projectId, projectId))
      .orderBy(asc(messages.createdAt), asc(messages.id))
      .all();
  }
}
