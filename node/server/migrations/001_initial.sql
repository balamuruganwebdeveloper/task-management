CREATE TABLE users (
  id UUID PRIMARY KEY,
  name TEXT NOT NULL CHECK (char_length(name) BETWEEN 1 AND 80),
  email TEXT NOT NULL UNIQUE CHECK (char_length(email) BETWEEN 3 AND 254 AND email = lower(email)),
  password_hash TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE sessions (
  id UUID PRIMARY KEY,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE CHECK (char_length(token_hash) = 64),
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  expires_at TIMESTAMPTZ NOT NULL,
  CHECK (expires_at > created_at)
);
CREATE INDEX sessions_user_idx ON sessions(user_id);
CREATE INDEX sessions_expiry_idx ON sessions(expires_at);

CREATE TABLE auth_limits (
  key TEXT PRIMARY KEY CHECK (char_length(key) = 64),
  attempts INTEGER NOT NULL CHECK (attempts > 0),
  reset_at TIMESTAMPTZ NOT NULL
);
CREATE INDEX auth_limits_reset_idx ON auth_limits(reset_at);

CREATE TABLE user_preferences (
  user_id UUID PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  layout TEXT NOT NULL DEFAULT 'board' CHECK (layout IN ('board','list','calendar')),
  sort TEXT NOT NULL DEFAULT 'newest' CHECK (sort IN ('newest','due','priority')),
  browser_alerts BOOLEAN NOT NULL DEFAULT FALSE,
  notified_keys JSONB NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(notified_keys) = 'array' AND jsonb_array_length(notified_keys) <= 500),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE projects (
  id UUID PRIMARY KEY,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL CHECK (char_length(name) BETWEEN 1 AND 48),
  name_key TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '' CHECK (char_length(description) <= 1000),
  color TEXT NOT NULL DEFAULT 'violet' CHECK (color IN ('violet','coral','blue','green','amber')),
  target_date TEXT CHECK (target_date ~ '^\d{4}-\d{2}-\d{2}$'),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  archived_at TEXT,
  version INTEGER NOT NULL DEFAULT 1 CHECK (version > 0),
  UNIQUE (user_id, name_key),
  UNIQUE (user_id, id)
);
CREATE INDEX projects_owner_archive_idx ON projects(user_id, archived_at);

CREATE TABLE tasks (
  id UUID PRIMARY KEY,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title TEXT NOT NULL CHECK (char_length(title) BETWEEN 1 AND 160),
  description TEXT NOT NULL DEFAULT '' CHECK (char_length(description) <= 4000),
  status TEXT NOT NULL DEFAULT 'todo' CHECK (status IN ('todo','in_progress','done')),
  priority TEXT NOT NULL DEFAULT 'medium' CHECK (priority IN ('low','medium','high')),
  project TEXT NOT NULL CHECK (char_length(project) BETWEEN 1 AND 48),
  project_id UUID NOT NULL,
  due_date TEXT CHECK (due_date ~ '^\d{4}-\d{2}-\d{2}$'),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  completed_at TEXT,
  deleted_at TEXT,
  version INTEGER NOT NULL DEFAULT 1 CHECK (version > 0),
  is_sample BOOLEAN NOT NULL DEFAULT FALSE,
  subtasks JSONB NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(subtasks) = 'array' AND jsonb_array_length(subtasks) <= 40),
  recurrence TEXT NOT NULL DEFAULT 'none' CHECK (recurrence IN ('none','daily','weekly','monthly')),
  repeat_anchor_day INTEGER CHECK (repeat_anchor_day BETWEEN 1 AND 31),
  generated_from UUID UNIQUE,
  reminder_at TEXT,
  reminder_dismissed_at TEXT,
  UNIQUE (user_id, id),
  FOREIGN KEY (user_id, project_id) REFERENCES projects(user_id, id),
  FOREIGN KEY (user_id, generated_from) REFERENCES tasks(user_id, id) DEFERRABLE INITIALLY DEFERRED,
  CHECK (recurrence = 'none' OR due_date IS NOT NULL)
);
CREATE INDEX tasks_owner_active_idx ON tasks(user_id, deleted_at);
CREATE INDEX tasks_owner_project_idx ON tasks(user_id, project_id);
