import type { DatabaseSync } from "andromeda:sqlite";
import type { Context as FrameworkContext } from "persei/context.ts";
import type { Session } from "persei/session.ts";
import type { User } from "./db.ts";

export type IslandsMap = Record<string, (props: Record<string, unknown>) => unknown>;

export interface ListState {
  db: DatabaseSync;
  islands: IslandsMap;
  session: Session;
  user: User | null;
  unreadCount: number;
  githubAuthEnabled: boolean;
}

export type Context = FrameworkContext<ListState>;
