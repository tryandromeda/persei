import type { DatabaseSync } from "andromeda:sqlite";
import type { Context as FrameworkContext } from "persei/context.ts";
import type { Session } from "persei/session.ts";
import type { User } from "./db.ts";

export type IslandsMap = Record<string, (props: Record<string, unknown>) => unknown>;

export interface CantinaState {
  db: DatabaseSync;
  islands: IslandsMap;
  session: Session;
  user: User | null;
  githubAuthEnabled: boolean;
  publicOrigin: string;
  encryptionKey: string;
}

export type Context = FrameworkContext<CantinaState>;
