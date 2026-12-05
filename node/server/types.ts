import type { QueryResultRow } from "pg";
import type { PublicUser } from "../shared/contracts";

export type { QueryResultRow };
export type DatabaseResult<T extends QueryResultRow = QueryResultRow> = { rows: T[]; rowCount: number | null };
export interface DatabaseQuery {
  query<T extends QueryResultRow = QueryResultRow>(text: string, values?: unknown[]): Promise<DatabaseResult<T>>;
}
export interface DatabaseClient extends DatabaseQuery { release(): void }
export interface Database extends DatabaseQuery {
  connect(): Promise<DatabaseClient>;
  end(): Promise<void>;
}
export type AuthContext = {
  user: PublicUser;
  session: { id: string; tokenHash: string; expiresAt: string };
  rawSessionToken: string;
  csrfToken: string;
};

declare global {
  namespace Express {
    interface Locals { auth?: AuthContext }
  }
}

export class HttpError extends Error {
  constructor(public readonly status: number, message: string) { super(message); this.name = "HttpError"; }
}
