CREATE TABLE IF NOT EXISTS users(id text PRIMARY KEY,email text UNIQUE NOT NULL,created_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS login_codes(email text PRIMARY KEY,digest text NOT NULL,expires_at timestamptz NOT NULL,attempts int NOT NULL DEFAULT 0,sent_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS sessions(id text PRIMARY KEY,user_id text NOT NULL REFERENCES users(id),expires_at timestamptz NOT NULL,created_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS workspaces(id text PRIMARY KEY,slug text UNIQUE NOT NULL,name text NOT NULL,revision bigint NOT NULL DEFAULT 0,created_at timestamptz NOT NULL DEFAULT now());
ALTER TABLE workspaces ADD COLUMN IF NOT EXISTS created_at timestamptz NOT NULL DEFAULT now();
CREATE TABLE IF NOT EXISTS memberships(workspace_id text REFERENCES workspaces(id),user_id text REFERENCES users(id),role text NOT NULL CHECK(role IN ('admin','member','viewer')),PRIMARY KEY(workspace_id,user_id));
CREATE TABLE IF NOT EXISTS join_requests(id text PRIMARY KEY,workspace_id text REFERENCES workspaces(id),user_id text REFERENCES users(id),message text NOT NULL DEFAULT '',status text NOT NULL DEFAULT 'pending',created_at timestamptz NOT NULL DEFAULT now(),UNIQUE(workspace_id,user_id));
CREATE TABLE IF NOT EXISTS invites(id text PRIMARY KEY,workspace_id text REFERENCES workspaces(id),email text NOT NULL,role text NOT NULL CHECK(role IN ('member','viewer')),status text NOT NULL DEFAULT 'pending',expires_at timestamptz NOT NULL,created_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS pages(id text PRIMARY KEY,workspace_id text NOT NULL REFERENCES workspaces(id),metadata jsonb NOT NULL,trashed boolean NOT NULL DEFAULT false,deleted boolean NOT NULL DEFAULT false,content jsonb,version bigint NOT NULL DEFAULT 0,lineage text,sequence numeric(20,0));
-- Page activity is server-owned. Leave existing rows undated until a real edit.
ALTER TABLE pages ADD COLUMN IF NOT EXISTS activity_created_at timestamptz,
  ADD COLUMN IF NOT EXISTS activity_created_by text REFERENCES users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS activity_edited_at timestamptz,
  ADD COLUMN IF NOT EXISTS activity_edited_by text REFERENCES users(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS pages_workspace ON pages(workspace_id);
CREATE INDEX IF NOT EXISTS sessions_user ON sessions(user_id);
CREATE TABLE IF NOT EXISTS mcp_tokens(id text PRIMARY KEY,user_id text NOT NULL REFERENCES users(id),label text NOT NULL,expires_at timestamptz NOT NULL,created_at timestamptz NOT NULL DEFAULT now(),last_used_at timestamptz);
CREATE INDEX IF NOT EXISTS mcp_tokens_user ON mcp_tokens(user_id);
CREATE TABLE IF NOT EXISTS email_rate_limits(key text PRIMARY KEY,window_start timestamptz NOT NULL DEFAULT now(),count int NOT NULL);
CREATE TABLE IF NOT EXISTS assets(name text PRIMARY KEY,workspace_id text NOT NULL REFERENCES workspaces(id),document_id text NOT NULL REFERENCES pages(id),created_at timestamptz NOT NULL DEFAULT now());
-- Unused since instance_admins (§5.1); keep the empty table rather than drop it mid-flight.
CREATE TABLE IF NOT EXISTS bootstrap_markers(name text PRIMARY KEY,created_at timestamptz NOT NULL DEFAULT now());
ALTER TABLE pages ADD COLUMN IF NOT EXISTS admission_started boolean NOT NULL DEFAULT false;
CREATE TABLE IF NOT EXISTS schema_migrations(version int PRIMARY KEY,applied_at timestamptz NOT NULL DEFAULT now());
INSERT INTO schema_migrations(version) VALUES(1) ON CONFLICT DO NOTHING;
CREATE TABLE IF NOT EXISTS ai_credentials(scope text NOT NULL CHECK(scope IN ('personal','workspace')),owner_id text NOT NULL,encrypted_key bytea,model text NOT NULL DEFAULT '',updated_at timestamptz NOT NULL DEFAULT now(),PRIMARY KEY(scope,owner_id));
INSERT INTO schema_migrations(version) VALUES(2) ON CONFLICT DO NOTHING;

-- Workspace images do not require an existing page (emoji and cover uploads).
ALTER TABLE assets ALTER COLUMN document_id DROP NOT NULL;
CREATE TABLE IF NOT EXISTS workspace_emojis(id text PRIMARY KEY,workspace_id text NOT NULL REFERENCES workspaces(id),name text NOT NULL,url text NOT NULL,created_by text NOT NULL REFERENCES users(id),created_at timestamptz NOT NULL DEFAULT now(),UNIQUE(workspace_id,name));
INSERT INTO schema_migrations(version) VALUES(3) ON CONFLICT DO NOTHING;

-- Permissions par page. La visibilité s'hérite du parent tant qu'elle vaut 'inherit' ;
-- un partage nommé s'ajoute par-dessus. Conception : docs/plans/2026-11-13-page-permissions-design.md
ALTER TABLE pages ADD COLUMN IF NOT EXISTS visibility text NOT NULL DEFAULT 'inherit' CHECK(visibility IN ('inherit','private','workspace'));
-- Compatibilité : ce qui existait reste ouvert à l'espace. Le schéma étant rejoué à
-- chaque démarrage, ce rattrapage se conditionne à sa propre première exécution.
UPDATE pages SET visibility='workspace' WHERE coalesce(metadata->>'parentId','')='' AND visibility='inherit' AND NOT EXISTS(SELECT 1 FROM schema_migrations WHERE version=4);
CREATE TABLE IF NOT EXISTS page_shares(page_id text NOT NULL REFERENCES pages(id),user_id text NOT NULL REFERENCES users(id),level text NOT NULL CHECK(level IN ('view','edit','full')),granted_by text NOT NULL REFERENCES users(id),created_at timestamptz NOT NULL DEFAULT now(),PRIMARY KEY(page_id,user_id));
CREATE INDEX IF NOT EXISTS page_shares_user ON page_shares(user_id);
INSERT INTO schema_migrations(version) VALUES(4) ON CONFLICT DO NOTHING;

-- Instance self-host : réglages, administrateurs, jeton de setup.
-- Conception : docs/plans/2026-11-14-self-host-product-plan.md
CREATE TABLE IF NOT EXISTS instance_settings(
  id boolean PRIMARY KEY DEFAULT true CHECK(id),
  name text NOT NULL DEFAULT 'Blok',
  signup_policy text NOT NULL DEFAULT 'invite'
    CHECK(signup_policy IN ('invite','domain','open')),
  signup_domains text[] NOT NULL DEFAULT '{}',
  workspace_creation text NOT NULL DEFAULT 'admins_only'
    CHECK(workspace_creation IN ('anyone','admins_only','disabled')),
  default_workspace_id text REFERENCES workspaces(id),
  setup_completed_at timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by text REFERENCES users(id));
CREATE TABLE IF NOT EXISTS instance_admins(
  user_id text PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  granted_by text REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now());
-- Pas de jeton de premier démarrage : l'assistant est ouvert tant que le setup
-- n'est pas fait, comme celui d'AFFiNE. Le DROP rattrape les instances qui ont
-- tourné sur la version intermédiaire qui en frappait un.
DROP TABLE IF EXISTS setup_tokens;
ALTER TABLE users ADD COLUMN IF NOT EXISTS name text NOT NULL DEFAULT '';
INSERT INTO instance_settings DEFAULT VALUES ON CONFLICT DO NOTHING;
-- Une instance qui a déjà des membres n'attend pas d'assistant.
UPDATE instance_settings SET setup_completed_at=now()
 WHERE setup_completed_at IS NULL AND EXISTS(SELECT 1 FROM memberships);
-- ...et elle garde les politiques sous lesquelles elle tournait.
-- Le schéma étant rejoué à chaque démarrage, ce rattrapage se conditionne
-- à sa propre première exécution — sinon chaque redémarrage écraserait le
-- choix de l'administrateur.
UPDATE instance_settings SET signup_policy='open', workspace_creation='anyone'
 WHERE NOT EXISTS(SELECT 1 FROM schema_migrations WHERE version=5)
   AND EXISTS(SELECT 1 FROM memberships);
-- Un espace unique est l'espace par défaut : le client cesse de nommer un slug.
UPDATE instance_settings SET default_workspace_id=(SELECT id FROM workspaces)
 WHERE default_workspace_id IS NULL AND (SELECT count(*) FROM workspaces)=1;
INSERT INTO schema_migrations(version) VALUES(5) ON CONFLICT DO NOTHING;

-- An entry in the directory never grants access to pages. Both sides of
-- membership belong to the same workspace and expire with it.
CREATE TABLE IF NOT EXISTS teamspaces (
  id text PRIMARY KEY,
  workspace_id text NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  name text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, id)
);
CREATE TABLE IF NOT EXISTS teamspace_members (
  workspace_id text NOT NULL,
  teamspace_id text NOT NULL,
  user_id text NOT NULL,
  PRIMARY KEY (workspace_id, teamspace_id, user_id),
  FOREIGN KEY (workspace_id, teamspace_id) REFERENCES teamspaces(workspace_id, id) ON DELETE CASCADE,
  FOREIGN KEY (workspace_id, user_id) REFERENCES memberships(workspace_id, user_id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS teamspace_members_user ON teamspace_members(workspace_id, user_id);
INSERT INTO schema_migrations(version) VALUES(6) ON CONFLICT DO NOTHING;

CREATE UNIQUE INDEX IF NOT EXISTS pages_workspace_id_id ON pages(workspace_id,id);
CREATE TABLE IF NOT EXISTS teamspace_pages (
  workspace_id text NOT NULL,
  teamspace_id text NOT NULL,
  page_id text NOT NULL,
  PRIMARY KEY (workspace_id,teamspace_id,page_id),
  FOREIGN KEY (workspace_id,teamspace_id) REFERENCES teamspaces(workspace_id,id) ON DELETE CASCADE,
  FOREIGN KEY (workspace_id,page_id) REFERENCES pages(workspace_id,id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS teamspace_pages_page ON teamspace_pages(workspace_id,page_id);
INSERT INTO schema_migrations(version) VALUES(7) ON CONFLICT DO NOTHING;

-- Only an explicitly requested permanent deletion schedules erasure.
CREATE TABLE IF NOT EXISTS page_purge_requests (
  page_id text PRIMARY KEY REFERENCES pages(id),
  requested_by text NOT NULL,
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  completed_at timestamptz
);
CREATE INDEX IF NOT EXISTS page_purge_due ON page_purge_requests(next_attempt_at) WHERE completed_at IS NULL;
INSERT INTO schema_migrations(version) VALUES(8) ON CONFLICT DO NOTHING;

ALTER TABLE users ADD COLUMN IF NOT EXISTS password_hash text;
INSERT INTO schema_migrations(version) VALUES(9) ON CONFLICT DO NOTHING;

CREATE TABLE IF NOT EXISTS workspace_notifications (
  id text PRIMARY KEY DEFAULT gen_random_uuid()::text,
  workspace_id text NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  recipient_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  actor_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  type text NOT NULL CHECK(type IN ('join_requested','join_approved','join_rejected')),
  created_at timestamptz NOT NULL DEFAULT now(),
  read_at timestamptz
);
CREATE INDEX IF NOT EXISTS workspace_notifications_inbox
  ON workspace_notifications(workspace_id,recipient_id,(read_at IS NULL) DESC,created_at DESC,id DESC);

-- Keep existing pending requests visible when an installation first gains an inbox.
WITH upgrade AS (
  INSERT INTO schema_migrations(version) VALUES(10) ON CONFLICT DO NOTHING RETURNING version
)
INSERT INTO workspace_notifications(workspace_id,recipient_id,actor_id,type,created_at)
SELECT j.workspace_id,m.user_id,j.user_id,'join_requested',j.created_at
FROM upgrade CROSS JOIN join_requests j JOIN memberships m ON m.workspace_id=j.workspace_id
WHERE j.status='pending' AND m.role='admin';

-- Events that link to a page follow the page's visibility, including after deletion.
CREATE TABLE IF NOT EXISTS workspace_calendar_events (
  workspace_id text NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  id uuid NOT NULL,
  title text NOT NULL CHECK (length(title) BETWEEN 1 AND 300),
  starts_at timestamptz NOT NULL,
  ends_at timestamptz NOT NULL CHECK (ends_at > starts_at),
  all_day boolean NOT NULL,
  page_id text,
  revision integer NOT NULL DEFAULT 1 CHECK (revision > 0),
  PRIMARY KEY (workspace_id, id),
  FOREIGN KEY (workspace_id, page_id) REFERENCES pages(workspace_id, id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS workspace_calendar_range ON workspace_calendar_events(workspace_id, all_day, starts_at);
INSERT INTO schema_migrations(version) VALUES(11) ON CONFLICT DO NOTHING;

CREATE TABLE IF NOT EXISTS calendar_google_connections (
  workspace_id text NOT NULL,
  user_id text NOT NULL,
  refresh_secret text NOT NULL,
  access_secret text NOT NULL,
  access_expires_at timestamptz NOT NULL,
  PRIMARY KEY (workspace_id,user_id),
  FOREIGN KEY (workspace_id,user_id) REFERENCES memberships(workspace_id,user_id) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS calendar_google_states (
  digest text PRIMARY KEY,
  workspace_id text NOT NULL,
  user_id text NOT NULL,
  verifier text NOT NULL,
  expires_at timestamptz NOT NULL,
  used boolean NOT NULL DEFAULT false,
  UNIQUE(workspace_id,user_id),
  FOREIGN KEY (workspace_id,user_id) REFERENCES memberships(workspace_id,user_id) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS workspace_calendar_feeds (
  workspace_id text NOT NULL,
  user_id text NOT NULL,
  id uuid NOT NULL,
  label text NOT NULL,
  secret text NOT NULL,
  PRIMARY KEY(workspace_id,user_id,id),
  FOREIGN KEY(workspace_id,user_id) REFERENCES memberships(workspace_id,user_id) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS calendar_availability_shares (
  workspace_id text NOT NULL,
  user_id text NOT NULL,
  PRIMARY KEY(workspace_id,user_id),
  FOREIGN KEY(workspace_id,user_id) REFERENCES memberships(workspace_id,user_id) ON DELETE CASCADE
);
INSERT INTO schema_migrations(version) VALUES(12) ON CONFLICT DO NOTHING;

-- A packaged Tauri data directory has one device identity, independent of mail accounts.
CREATE TABLE IF NOT EXISTS desktop_device_account (
  singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton),
  user_id text UNIQUE NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  workspace_id text REFERENCES workspaces(id) ON DELETE SET NULL
);
INSERT INTO schema_migrations(version) VALUES(13) ON CONFLICT DO NOTHING;

-- The immutable import receipt outlives individual pages: a later deletion or edit
-- must never cause those files to be re-imported on the next app launch.
CREATE TABLE IF NOT EXISTS desktop_disk_imports (
  source text PRIMARY KEY,
  workspace_id text REFERENCES workspaces(id) ON DELETE SET NULL,
  active_page_id text,
  imported_at timestamptz NOT NULL DEFAULT now(),
  counts jsonb NOT NULL
);
CREATE TABLE IF NOT EXISTS desktop_disk_originals (
  source text NOT NULL REFERENCES desktop_disk_imports(source),
  filename text NOT NULL,
  sha256 text NOT NULL,
  bytes bytea NOT NULL,
  PRIMARY KEY(source,filename)
);
INSERT INTO schema_migrations(version) VALUES(14) ON CONFLICT DO NOTHING;

-- Earlier desktop imports attached database row documents as ordinary child pages.
-- The archived registry distinguishes those sheets from children listed in the old tree.
WITH upgrade AS (
  INSERT INTO schema_migrations(version) VALUES(15) ON CONFLICT DO NOTHING RETURNING version
), imports AS (
  SELECT d.workspace_id, convert_from(r.bytes,'UTF8')::jsonb AS registry,
         convert_from(i.bytes,'UTF8')::jsonb AS old_index
  FROM upgrade CROSS JOIN desktop_disk_imports d
  JOIN desktop_disk_originals r ON r.source=d.source AND r.filename='row-bodies.json'
  JOIN desktop_disk_originals i ON i.source=d.source AND i.filename='index.json'
)
UPDATE pages p SET metadata=p.metadata || '{"databaseRowBody":true}'::jsonb
FROM imports CROSS JOIN LATERAL jsonb_each(imports.registry) AS sheet(id,entry)
WHERE p.workspace_id=imports.workspace_id AND p.id=sheet.id
  AND p.metadata->>'parentId'=sheet.entry->>'documentId'
  AND NOT EXISTS (
    SELECT FROM jsonb_array_elements((imports.old_index->'pages') || coalesce(imports.old_index->'trash','[]'::jsonb)) original
    WHERE original->>'id'=sheet.id
  );

-- Calendar selection belongs to the person and is revoked alongside their workspace membership.
CREATE TABLE IF NOT EXISTS calendar_workspace_preferences (
  workspace_id text NOT NULL,
  user_id text NOT NULL,
  connected boolean NOT NULL DEFAULT false,
  visible boolean NOT NULL DEFAULT true,
  PRIMARY KEY (workspace_id,user_id),
  FOREIGN KEY (workspace_id,user_id) REFERENCES memberships(workspace_id,user_id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS calendar_workspace_preferences_user ON calendar_workspace_preferences(user_id);
INSERT INTO schema_migrations(version) VALUES(16) ON CONFLICT DO NOTHING;

-- Copies delivered to different admins share a cycle with the applicant's decision.
-- A new submission after a rejection starts a separate cycle.
ALTER TABLE join_requests ADD COLUMN IF NOT EXISTS notification_cycle uuid NOT NULL DEFAULT gen_random_uuid();
ALTER TABLE workspace_notifications ADD COLUMN IF NOT EXISTS request_cycle uuid;
CREATE UNIQUE INDEX IF NOT EXISTS workspace_notification_decision_cycle
  ON workspace_notifications(workspace_id, request_cycle) WHERE type IN ('join_approved','join_rejected');
-- Reconstruct older decisions only when the recorded interval contains one submission.
-- All admin copies of the same submission have the same transaction timestamp.
WITH decisions AS (
  UPDATE workspace_notifications SET request_cycle=gen_random_uuid()
  WHERE type IN ('join_approved','join_rejected') AND request_cycle IS NULL
    AND NOT EXISTS (SELECT FROM schema_migrations WHERE version=17)
  RETURNING workspace_id,recipient_id,created_at,request_cycle
), intervals AS (
  SELECT *,lag(created_at) OVER (PARTITION BY workspace_id,recipient_id ORDER BY created_at) AS previous_at
  FROM decisions
), matches AS (
  SELECT i.request_cycle,n.id,n.created_at FROM intervals i JOIN workspace_notifications n
    ON n.workspace_id=i.workspace_id AND n.actor_id=i.recipient_id AND n.type='join_requested'
    AND n.created_at < i.created_at AND (i.previous_at IS NULL OR n.created_at > i.previous_at)
), unambiguous AS (
  SELECT request_cycle FROM matches GROUP BY request_cycle HAVING min(created_at)=max(created_at)
)
UPDATE workspace_notifications n SET request_cycle=m.request_cycle
FROM matches m JOIN unambiguous USING(request_cycle) WHERE n.id=m.id AND n.request_cycle IS NULL;

WITH upgrade AS (
  INSERT INTO schema_migrations(version) VALUES(17) ON CONFLICT DO NOTHING RETURNING version
)
UPDATE workspace_notifications n SET request_cycle=j.notification_cycle
FROM upgrade CROSS JOIN join_requests j
WHERE j.workspace_id=n.workspace_id AND j.user_id=n.actor_id AND j.status='pending'
  AND n.type='join_requested' AND n.created_at=j.created_at AND n.request_cycle IS NULL;

ALTER TABLE workspace_notifications ADD COLUMN IF NOT EXISTS archived_at timestamptz;
INSERT INTO schema_migrations(version) VALUES(18) ON CONFLICT DO NOTHING;

-- Add directory metadata without assigning an invented owner to existing teams.
ALTER TABLE workspaces ADD COLUMN IF NOT EXISTS restrict_teamspace_creation boolean NOT NULL DEFAULT false;
ALTER TABLE teamspaces ADD COLUMN IF NOT EXISTS description text NOT NULL DEFAULT '';
ALTER TABLE teamspaces ADD COLUMN IF NOT EXISTS icon text NOT NULL DEFAULT '';
ALTER TABLE teamspaces ADD COLUMN IF NOT EXISTS is_default boolean NOT NULL DEFAULT false;
ALTER TABLE teamspaces ADD COLUMN IF NOT EXISTS owner_managed boolean NOT NULL DEFAULT false;
ALTER TABLE teamspaces ADD COLUMN IF NOT EXISTS updated_at timestamptz;
UPDATE teamspaces SET updated_at=created_at WHERE updated_at IS NULL;
ALTER TABLE teamspaces ALTER COLUMN updated_at SET DEFAULT now(), ALTER COLUMN updated_at SET NOT NULL;
ALTER TABLE teamspace_members ADD COLUMN IF NOT EXISTS role text NOT NULL DEFAULT 'member' CHECK(role IN ('owner','member'));

-- Serialize admissions against default-team updates, including invitation acceptance.
CREATE OR REPLACE FUNCTION lock_workspace_teamspace_defaults() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM 1 FROM workspaces WHERE id=NEW.workspace_id FOR KEY SHARE;
  RETURN NEW;
END $$;
CREATE OR REPLACE TRIGGER lock_workspace_teamspace_defaults BEFORE INSERT ON memberships
FOR EACH ROW EXECUTE FUNCTION lock_workspace_teamspace_defaults();

CREATE OR REPLACE FUNCTION join_default_teamspaces() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO teamspace_members(workspace_id,teamspace_id,user_id)
  SELECT NEW.workspace_id,id,NEW.user_id FROM teamspaces WHERE workspace_id=NEW.workspace_id AND is_default
  ON CONFLICT DO NOTHING;
  RETURN NEW;
END $$;
CREATE OR REPLACE TRIGGER join_default_teamspaces AFTER INSERT ON memberships
FOR EACH ROW EXECUTE FUNCTION join_default_teamspaces();

CREATE OR REPLACE FUNCTION touch_teamspace_directory() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP='DELETE' THEN
    UPDATE teamspaces SET updated_at=now() WHERE workspace_id=OLD.workspace_id AND id=OLD.teamspace_id;
  ELSE
    UPDATE teamspaces SET updated_at=now() WHERE workspace_id=NEW.workspace_id AND id=NEW.teamspace_id;
  END IF;
  RETURN NULL;
END $$;
CREATE OR REPLACE TRIGGER touch_teamspace_roster AFTER INSERT OR DELETE OR UPDATE OF role ON teamspace_members
FOR EACH ROW EXECUTE FUNCTION touch_teamspace_directory();
CREATE OR REPLACE TRIGGER touch_teamspace_pages AFTER INSERT OR DELETE ON teamspace_pages
FOR EACH ROW EXECUTE FUNCTION touch_teamspace_directory();
INSERT INTO schema_migrations(version) VALUES(19) ON CONFLICT DO NOTHING;

-- Discussion notifications inherit the page's access and are removed with it.
DO $$
BEGIN
  IF NOT EXISTS (SELECT FROM schema_migrations WHERE version=20) THEN
    ALTER TABLE workspace_notifications ADD COLUMN IF NOT EXISTS page_id text REFERENCES pages(id) ON DELETE CASCADE;
    ALTER TABLE workspace_notifications ADD COLUMN IF NOT EXISTS comment_id text;
    ALTER TABLE workspace_notifications ALTER COLUMN actor_id DROP NOT NULL;
    ALTER TABLE workspace_notifications DROP CONSTRAINT workspace_notifications_type_check;
    ALTER TABLE workspace_notifications ADD CONSTRAINT workspace_notifications_type_check CHECK (
      (type IN ('join_requested','join_approved','join_rejected') AND actor_id IS NOT NULL AND page_id IS NULL AND comment_id IS NULL)
      OR (type IN ('comment_mention','comment_reply') AND page_id IS NOT NULL AND comment_id IS NOT NULL)
    );
    CREATE UNIQUE INDEX workspace_notifications_comment_recipient
      ON workspace_notifications(page_id,comment_id,recipient_id) WHERE comment_id IS NOT NULL;
    INSERT INTO schema_migrations(version) VALUES(20);
  END IF;
END $$;

-- Invitations follow both the workspace membership and the lifetime of the event.
DO $$
BEGIN
  IF NOT EXISTS (SELECT FROM schema_migrations WHERE version=21) THEN
    ALTER TABLE workspace_calendar_events ADD COLUMN IF NOT EXISTS organizer_id text REFERENCES users(id) ON DELETE SET NULL;
    ALTER TABLE workspace_calendar_events ADD COLUMN IF NOT EXISTS detached_private boolean NOT NULL DEFAULT false;
    CREATE TABLE calendar_participants (
      workspace_id text NOT NULL,
      event_id uuid NOT NULL,
      user_id text NOT NULL,
      PRIMARY KEY (workspace_id,event_id,user_id),
      FOREIGN KEY (workspace_id,event_id) REFERENCES workspace_calendar_events(workspace_id,id) ON DELETE CASCADE,
      FOREIGN KEY (workspace_id,user_id) REFERENCES memberships(workspace_id,user_id) ON DELETE CASCADE
    );
    ALTER TABLE workspace_notifications ADD COLUMN IF NOT EXISTS event_id uuid;
    ALTER TABLE workspace_notifications ADD FOREIGN KEY (workspace_id,event_id,recipient_id)
      REFERENCES calendar_participants(workspace_id,event_id,user_id) ON DELETE CASCADE;
    ALTER TABLE workspace_notifications DROP CONSTRAINT workspace_notifications_type_check;
    ALTER TABLE workspace_notifications ADD CONSTRAINT workspace_notifications_type_check CHECK (
      (type IN ('join_requested','join_approved','join_rejected') AND actor_id IS NOT NULL AND page_id IS NULL AND comment_id IS NULL AND event_id IS NULL)
      OR (type IN ('comment_mention','comment_reply') AND page_id IS NOT NULL AND comment_id IS NOT NULL AND event_id IS NULL)
      OR (type='calendar_invitation' AND event_id IS NOT NULL AND page_id IS NULL AND comment_id IS NULL)
    );
    INSERT INTO schema_migrations(version) VALUES(21);
  END IF;
END $$;

-- Preserve invitations when the attachment is purged without making a formerly
-- private event visible to unrelated workspace members.
CREATE OR REPLACE FUNCTION detach_invited_calendar_events() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  UPDATE workspace_calendar_events e SET page_id=NULL, detached_private=true, revision=revision+1
    WHERE workspace_id=OLD.workspace_id AND page_id=OLD.id AND EXISTS (
      SELECT FROM calendar_participants p WHERE p.workspace_id=e.workspace_id AND p.event_id=e.id);
  RETURN OLD;
END $$;
CREATE OR REPLACE TRIGGER detach_invited_calendar_events BEFORE DELETE ON pages
  FOR EACH ROW EXECUTE FUNCTION detach_invited_calendar_events();

-- Who wants which e-mails, per member of a workspace. Absent means no: mail
-- leaves only on a row that says so, so a member who never opened the setting
-- receives nothing.
DO $$
BEGIN
  IF NOT EXISTS (SELECT FROM schema_migrations WHERE version=22) THEN
    CREATE TABLE email_notification_preferences (
      workspace_id text NOT NULL,
      user_id text NOT NULL,
      activity boolean NOT NULL DEFAULT false,
      always boolean NOT NULL DEFAULT false,
      page_updates boolean NOT NULL DEFAULT false,
      digest boolean NOT NULL DEFAULT false,
      PRIMARY KEY (workspace_id,user_id),
      FOREIGN KEY (workspace_id,user_id) REFERENCES memberships(workspace_id,user_id) ON DELETE CASCADE
    );
    INSERT INTO schema_migrations(version) VALUES(22);
  END IF;
END $$;

-- Les événements méritent leur propre choix : quelqu'un peut vouloir savoir
-- qu'on l'invite sans vouloir chaque mention dans un commentaire.
DO $$
BEGIN
  IF NOT EXISTS (SELECT FROM schema_migrations WHERE version=23) THEN
    ALTER TABLE email_notification_preferences ADD COLUMN IF NOT EXISTS calendar_invites boolean NOT NULL DEFAULT false;
    ALTER TABLE email_notification_preferences ADD COLUMN IF NOT EXISTS calendar_responses boolean NOT NULL DEFAULT false;
    INSERT INTO schema_migrations(version) VALUES(23);
  END IF;
END $$;

-- La réponse d'un invité, pour que l'organisateur puisse l'apprendre.
DO $$
BEGIN
  IF NOT EXISTS (SELECT FROM schema_migrations WHERE version=24) THEN
    ALTER TABLE calendar_participants ADD COLUMN IF NOT EXISTS response text NOT NULL DEFAULT 'needs-action'
      CHECK (response IN ('needs-action','accepted','declined','tentative'));
    ALTER TABLE workspace_notifications DROP CONSTRAINT workspace_notifications_type_check;
    ALTER TABLE workspace_notifications ADD CONSTRAINT workspace_notifications_type_check CHECK (
      (type IN ('join_requested','join_approved','join_rejected') AND actor_id IS NOT NULL AND page_id IS NULL AND comment_id IS NULL AND event_id IS NULL)
      OR (type IN ('comment_mention','comment_reply') AND page_id IS NOT NULL AND comment_id IS NOT NULL AND event_id IS NULL)
      OR (type IN ('calendar_invitation','calendar_response') AND event_id IS NOT NULL AND page_id IS NULL AND comment_id IS NULL)
    );
    INSERT INTO schema_migrations(version) VALUES(24);
  END IF;
END $$;

-- Le commutateur d'espace : un administrateur peut couper tous les e-mails de
-- notification d'un coup, sans toucher aux préférences de chaque membre, qui
-- retrouvent la main dès qu'il le rouvre.
DO $$
BEGIN
  IF NOT EXISTS (SELECT FROM schema_migrations WHERE version=25) THEN
    ALTER TABLE workspaces ADD COLUMN IF NOT EXISTS allow_notification_mail boolean NOT NULL DEFAULT true;
    INSERT INTO schema_migrations(version) VALUES(25);
  END IF;
END $$;

-- L'icône de l'espace, aux mêmes bornes que celle des espaces d'équipe : un
-- émoji, une icône nommée, ou un PNG de 96 px au plus encodé sur place. Jamais
-- une URL distante, qui ferait sortir une requête du client à chaque affichage.
DO $$
BEGIN
  IF NOT EXISTS (SELECT FROM schema_migrations WHERE version=26) THEN
    ALTER TABLE workspaces ADD COLUMN IF NOT EXISTS icon text NOT NULL DEFAULT '';
    INSERT INTO schema_migrations(version) VALUES(26);
  END IF;
END $$;

-- Background embedding is a separate opt-in from the shared chat credential.
ALTER TABLE ai_credentials ADD COLUMN IF NOT EXISTS embeddings_enabled boolean NOT NULL DEFAULT false;
INSERT INTO schema_migrations(version) VALUES(27) ON CONFLICT DO NOTHING;

-- Daily UTC aggregates. The empty actor is reserved for background indexing.
CREATE TABLE IF NOT EXISTS ai_usage_daily (
  workspace_id text NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  day date NOT NULL,
  actor text NOT NULL,
  feature text NOT NULL CHECK (feature IN ('chat','edit','query','index')),
  calls bigint NOT NULL DEFAULT 0,
  tokens bigint NOT NULL DEFAULT 0,
  measured bigint NOT NULL DEFAULT 0,
  PRIMARY KEY (workspace_id,day,actor,feature)
);
INSERT INTO schema_migrations(version) VALUES(28) ON CONFLICT DO NOTHING;

CREATE TABLE IF NOT EXISTS ai_usage_model_daily (
  workspace_id text NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  day date NOT NULL, actor text NOT NULL, feature text NOT NULL, model text NOT NULL,
  standard boolean NOT NULL, calls bigint NOT NULL, tokens bigint NOT NULL,
  measured bigint NOT NULL, detailed bigint NOT NULL, input bigint NOT NULL,
  cached bigint NOT NULL, output bigint NOT NULL,
  PRIMARY KEY(workspace_id, day, actor, feature, model, standard)
);
INSERT INTO schema_migrations(version) VALUES(29) ON CONFLICT DO NOTHING;

-- Search can read a just-edited page immediately. Once projected, its blocks
-- are searched by the same French lexemes without reopening the document.
CREATE TABLE IF NOT EXISTS page_lexical_state (
  page_id text PRIMARY KEY REFERENCES pages(id) ON DELETE CASCADE,
  recipe integer NOT NULL DEFAULT 0,
  retry_at timestamptz NOT NULL DEFAULT '-infinity'
);
CREATE INDEX IF NOT EXISTS page_lexical_pending ON page_lexical_state(recipe,retry_at,page_id);
CREATE TABLE IF NOT EXISTS page_lexical_blocks (
  page_id text NOT NULL REFERENCES page_lexical_state(page_id) ON DELETE CASCADE,
  block_id text, body text, words tsvector NOT NULL
);
-- A link's label is resolved against the reader's current permissions at search time.
ALTER TABLE page_lexical_blocks ADD COLUMN IF NOT EXISTS linked_page_id text;
CREATE INDEX IF NOT EXISTS page_lexical_link_targets ON page_lexical_blocks(linked_page_id,page_id)
  WHERE linked_page_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS page_lexical_by_page ON page_lexical_blocks(page_id);
CREATE INDEX IF NOT EXISTS page_lexical_words ON page_lexical_blocks USING gin(words);

-- Deleting one letter from a term gives a small candidate index for spelling
-- corrections. Terms are owned by a page so permissions can be applied first.
CREATE TABLE IF NOT EXISTS page_lexical_terms (
  page_id text NOT NULL REFERENCES page_lexical_state(page_id) ON DELETE CASCADE,
  term text NOT NULL, signatures text[] NOT NULL, PRIMARY KEY(page_id,term)
);
CREATE INDEX IF NOT EXISTS page_lexical_signatures ON page_lexical_terms USING gin(signatures);

CREATE OR REPLACE FUNCTION invalidate_page_lexical() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  DELETE FROM page_lexical_state WHERE page_id=NEW.id;
  IF NOT NEW.deleted AND NOT NEW.trashed THEN
    INSERT INTO page_lexical_state(page_id) VALUES(NEW.id);
  END IF;
  RETURN NEW;
END $$;
CREATE OR REPLACE TRIGGER queue_lexical_insert AFTER INSERT ON pages
  FOR EACH ROW EXECUTE FUNCTION invalidate_page_lexical();
CREATE OR REPLACE TRIGGER queue_lexical_update AFTER UPDATE OF content,metadata,deleted,trashed ON pages
  FOR EACH ROW WHEN (OLD.content IS DISTINCT FROM NEW.content OR
    (OLD.metadata->>'title') IS DISTINCT FROM (NEW.metadata->>'title') OR
    OLD.deleted<>NEW.deleted OR OLD.trashed<>NEW.trashed)
  EXECUTE FUNCTION invalidate_page_lexical();
DO $$ BEGIN
  IF NOT EXISTS (SELECT FROM schema_migrations WHERE version=30) THEN
    INSERT INTO page_lexical_state(page_id) SELECT id FROM pages WHERE NOT deleted AND NOT trashed
      ON CONFLICT DO NOTHING;
    INSERT INTO schema_migrations(version) VALUES(30);
  END IF;
END $$;
CREATE TABLE IF NOT EXISTS workspace_chats(id text PRIMARY KEY,workspace_id text NOT NULL REFERENCES workspaces(id),user_id text NOT NULL REFERENCES users(id),turns jsonb NOT NULL,updated_at timestamptz NOT NULL DEFAULT now());
CREATE INDEX IF NOT EXISTS workspace_chats_held_by ON workspace_chats(workspace_id,user_id,updated_at DESC);

-- A pending suggestion is itself the organizer's inbox item. Removing its
-- author from the invitation or changing the meeting time expires the action.
DO $$ BEGIN
  IF NOT EXISTS (SELECT FROM schema_migrations WHERE version=31) THEN
    ALTER TABLE workspace_notifications ADD COLUMN proposal_event_id uuid,
      ADD COLUMN proposed_start timestamptz,
      ADD FOREIGN KEY (workspace_id,proposal_event_id,actor_id)
        REFERENCES calendar_participants(workspace_id,event_id,user_id) ON DELETE CASCADE;
    CREATE UNIQUE INDEX calendar_pending_proposal
      ON workspace_notifications(workspace_id,proposal_event_id,actor_id) WHERE proposal_event_id IS NOT NULL;
    ALTER TABLE workspace_notifications DROP CONSTRAINT workspace_notifications_type_check;
    ALTER TABLE workspace_notifications ADD CONSTRAINT workspace_notifications_type_check CHECK (
      (type='calendar_proposal' AND proposal_event_id IS NOT NULL AND proposed_start IS NOT NULL AND actor_id IS NOT NULL
       AND event_id IS NULL AND page_id IS NULL AND comment_id IS NULL)
      OR (proposal_event_id IS NULL AND proposed_start IS NULL AND (
        (type IN ('join_requested','join_approved','join_rejected') AND actor_id IS NOT NULL AND page_id IS NULL AND comment_id IS NULL AND event_id IS NULL)
        OR (type IN ('comment_mention','comment_reply') AND page_id IS NOT NULL AND comment_id IS NOT NULL AND event_id IS NULL)
        OR (type IN ('calendar_invitation','calendar_response','calendar_proposal_accepted','calendar_proposal_declined')
            AND event_id IS NOT NULL AND page_id IS NULL AND comment_id IS NULL)
      ))
    );
    INSERT INTO schema_migrations(version) VALUES(31);
  END IF;
END $$;
CREATE OR REPLACE FUNCTION expire_calendar_proposals() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  DELETE FROM workspace_notifications WHERE workspace_id=NEW.workspace_id AND proposal_event_id=NEW.id;
  RETURN NEW;
END $$;
CREATE OR REPLACE TRIGGER expire_calendar_proposals AFTER UPDATE OF starts_at,ends_at,all_day ON workspace_calendar_events
  FOR EACH ROW WHEN ((OLD.starts_at,OLD.ends_at,OLD.all_day) IS DISTINCT FROM (NEW.starts_at,NEW.ends_at,NEW.all_day))
  EXECUTE FUNCTION expire_calendar_proposals();

-- Un rendez-vous appartient à son organisateur. Les événements antérieurs à la
-- migration 21, et ceux dont le compte organisateur a disparu, n'en ont aucun :
-- la reprise les rend à un administrateur de l'espace, choisi de façon stable.
-- Sans administrateur, l'organisateur reste nul et l'espace garde la main.
DO $$ BEGIN
  IF NOT EXISTS (SELECT FROM schema_migrations WHERE version=32) THEN
    UPDATE workspace_calendar_events e SET organizer_id=(
      SELECT min(m.user_id) FROM memberships m
       WHERE m.workspace_id=e.workspace_id AND m.role='admin')
     WHERE e.organizer_id IS NULL;
    INSERT INTO schema_migrations(version) VALUES(32);
  END IF;
END $$;

-- Migration 33 : le corps d'une ligne de database devient sa propre page.
--
-- Une ligne EST une page (modèle Notion) : son corps n'a rien à faire dans le
-- document parent, qui le recharge et le remonte à chaque ouverture. Mesuré sur
-- un export réel : les corps pèsent 53 à 82 % du temps d'ouverture (Tenants
-- 2062→702 ms, Tous Ambassadeurs 1090→201 ms).
--
-- NE PAS DÉPLOYER avant que l'hôte implémente DatabaseRowPages : une ligne
-- porterait un pageId que rien ne sait monter, et son corps disparaîtrait de
-- l'écran. Le garde ci-dessous laisse la migration inerte tant que le réglage
-- d'instance ne l'autorise pas.
--
-- Le sous-arbre ENTIER part, pas les enfants directs : les enfants d'un toggle
-- font partie du corps, et les laisser derrière les rendrait orphelins dans le
-- document parent — le corps reviendrait en morceaux.
ALTER TABLE instance_settings ADD COLUMN IF NOT EXISTS row_body_pages boolean NOT NULL DEFAULT false;
-- Les pages dont le content a ete reecrit ici. `content` est la PROJECTION d'un
-- journal Yjs : la room compare son empreinte a l'ouverture et refuse le document
-- (ProjectionDiverged, page-storage.ts:238). Arreter le serveur n'y change rien,
-- le journal est sur disque. Il faut, pour chacune de ces pages :
--     POST /api/blok/sync/<page_id>/reset
-- qui reconstruit le journal DEPUIS content (page-storage.ts:218, prepareReset) et
-- ejecte les connectes avec le code 4409. C'est le chemin prevu : « Explicit reset
-- is how the host adopts an externally changed record » (preview.ts:143).
CREATE TABLE IF NOT EXISTS row_body_migration_resets(
  page_id text PRIMARY KEY REFERENCES pages(id),
  rewritten_at timestamptz NOT NULL DEFAULT now(),
  reset_at timestamptz);
DO $$
DECLARE
  target record;
  blocks jsonb;
  row_id text;
  body jsonb;
  body_ids text[];
  new_page_id text;
BEGIN
  IF EXISTS (SELECT FROM schema_migrations WHERE version=33) THEN RETURN; END IF;
  -- Inerte tant que l'hôte ne sait pas monter une page de ligne. On ne marque
  -- PAS la version dans ce cas : le prochain démarrage, le réglage activé, la
  -- fera tourner pour de bon.
  IF NOT coalesce((SELECT row_body_pages FROM instance_settings),false) THEN RETURN; END IF;

  -- `NOT trashed` autant que `NOT deleted` : la room refuse TOUTE ecriture sur
  -- une page a la corbeille (403), donc `blokctl rowbodies settle` ne pourrait
  -- jamais la recaler. Sa projection resterait divergente, et la sortir de la
  -- corbeille rendrait un document qui refuse de s'ouvrir.
  FOR target IN
    SELECT id, workspace_id, content FROM pages
    WHERE NOT deleted AND NOT trashed AND jsonb_typeof(content->'blocks')='array'
  LOOP
    blocks := target.content->'blocks';

    LOOP
      -- La première ligne de cette page qui a encore un corps et pas de page.
      SELECT b->>'id' INTO row_id
      FROM jsonb_array_elements(blocks) b
      WHERE b->>'type'='database-row'
        AND coalesce(b->'data'->>'pageId','')=''
        AND EXISTS (SELECT 1 FROM jsonb_array_elements(blocks) c WHERE c->>'parent'=b->>'id')
      LIMIT 1;
      EXIT WHEN row_id IS NULL;

      -- Tout le sous-arbre, pas seulement les enfants directs.
      WITH RECURSIVE descendants AS (
        SELECT b FROM jsonb_array_elements(blocks) b WHERE b->>'parent'=row_id
        UNION ALL
        SELECT c FROM descendants d, jsonb_array_elements(blocks) c WHERE c->>'parent'=d.b->>'id'
      )
      -- Dans leur nouvelle page, les blocs attaches a la ligne sont des RACINES :
      -- garder `parent` les laisserait pointer une ligne restee dans le document
      -- parent, donc orphelins. Les blocs imbriques gardent le leur.
      SELECT coalesce(jsonb_agg(CASE WHEN b->>'parent'=row_id THEN b - 'parent' ELSE b END),'[]'::jsonb),
             coalesce(array_agg(b->>'id'),'{}')
      INTO body, body_ids FROM descendants;

      new_page_id := gen_random_uuid()::text;
      INSERT INTO pages(id,workspace_id,metadata,content,visibility)
      VALUES(new_page_id, target.workspace_id,
             jsonb_build_object('id',new_page_id,'parentId',target.id),
             jsonb_build_object('blocks',body), 'inherit');

      -- La ligne pointe sa page et cesse de nommer des enfants; le corps sort.
      SELECT coalesce(jsonb_agg(
               CASE WHEN b->>'id'=row_id
                 THEN (b - 'content') || jsonb_build_object('data', coalesce(b->'data','{}'::jsonb) || jsonb_build_object('pageId',new_page_id))
                 ELSE b END),'[]'::jsonb)
      INTO blocks
      FROM jsonb_array_elements(blocks) b
      WHERE NOT (b->>'id' = ANY(body_ids));

      row_id := NULL;
    END LOOP;

    IF blocks IS DISTINCT FROM target.content->'blocks' THEN
      UPDATE pages SET content = jsonb_set(content,'{blocks}',blocks), version = version + 1 WHERE id = target.id;
      -- Sa projection ne correspond plus a son journal: elle attend son reset.
      INSERT INTO row_body_migration_resets(page_id) VALUES(target.id) ON CONFLICT DO NOTHING;
    END IF;
  END LOOP;

  INSERT INTO schema_migrations(version) VALUES(33);
END $$;

-- Migration 34 : le titre et l'emoji de la sidebar viennent du document.
--
-- Ils vivaient en deux exemplaires : `content.title`/`content.icon`, qui
-- appartiennent au journal Yjs et que l'editeur ecrit, et `metadata.title`/
-- `metadata.icon`, l'index que lisent la sidebar, la recherche
-- (workspace-search.ts) et l'indexation (vector-index.ts). Le client recopiait
-- l'un dans l'autre a la main (desktop/src/workspace.ts, onChange du pageTitle),
-- donc les deux pouvaient diverger — un titre faux dans la sidebar.
--
-- BEFORE, pas AFTER : on corrige NEW.metadata dans la meme ecriture. Un second
-- UPDATE relancerait les triggers d'indexation pour rien.
-- Le trigger ne fait que LIRE content : aucune divergence de projection.
CREATE OR REPLACE FUNCTION derive_page_metadata() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF jsonb_typeof(NEW.content) <> 'object' THEN RETURN NEW; END IF;
  -- Un document sans titre ne vide pas l'index: il n'a rien a dire.
  IF jsonb_typeof(NEW.content->'title') = 'string' THEN
    NEW.metadata := jsonb_set(NEW.metadata,'{title}',NEW.content->'title');
  END IF;
  IF jsonb_typeof(NEW.content->'icon') = 'string' THEN
    NEW.metadata := jsonb_set(NEW.metadata,'{icon}',NEW.content->'icon');
  -- L'import Markdown ecrit l'emoji en objet {type,value} (markdown-import.ts),
  -- l'editeur en chaine. Les deux disent la meme chose; ne lire que la chaine
  -- faisait tomber la branche suivante et EFFACAIT l'icone de chaque page
  -- importee.
  ELSIF NEW.content->'icon'->>'type' = 'emoji' AND jsonb_typeof(NEW.content->'icon'->'value') = 'string' THEN
    NEW.metadata := jsonb_set(NEW.metadata,'{icon}',NEW.content->'icon'->'value');
  ELSIF jsonb_typeof(NEW.content->'blocks') = 'array' THEN
    -- Un emoji retire disparait de la cle: l'absence est l'information, et elle
    -- ne vaut que pour un document complet (il a ses blocs). Le titre, lui,
    -- n'est jamais efface ainsi: vider l'index ferait perdre le nom dans la
    -- sidebar d'un document qui n'en porte simplement pas.
    NEW.metadata := NEW.metadata - 'icon';
  END IF;
  RETURN NEW;
END $$;
CREATE OR REPLACE TRIGGER derive_metadata_insert BEFORE INSERT ON pages
  FOR EACH ROW EXECUTE FUNCTION derive_page_metadata();
CREATE OR REPLACE TRIGGER derive_metadata_update BEFORE UPDATE OF content ON pages
  FOR EACH ROW WHEN (OLD.content IS DISTINCT FROM NEW.content)
  EXECUTE FUNCTION derive_page_metadata();
DO $$ BEGIN
  IF NOT EXISTS (SELECT FROM schema_migrations WHERE version=34) THEN
    -- Rattrapage : les index deja divergents se recalent sur leur document.
    UPDATE pages SET metadata=jsonb_set(metadata,'{title}',content->'title')
      WHERE jsonb_typeof(content->'title')='string'
        AND metadata->>'title' IS DISTINCT FROM content->>'title';
    UPDATE pages SET metadata=jsonb_set(metadata,'{icon}',content->'icon')
      WHERE jsonb_typeof(content->'icon')='string'
        AND metadata->>'icon' IS DISTINCT FROM content->>'icon';
    INSERT INTO schema_migrations(version) VALUES(34);
  END IF;
END $$;

-- Migration 35 : l'emoji de la sidebar sort de l'objet que l'editeur ecrit.
--
-- La migration 34 lisait `content->'icon'` comme une chaine. L'editeur n'en
-- ecrit jamais : `readPageFields` (src/components/modules/yjs/page-fields.ts)
-- n'accepte qu'un objet — {"type":"emoji","value":"X"} ou
-- {"type":"image","url":"..."} — et `exportPage` le recopie tel quel. La
-- premiere branche ne se declenchait donc jamais, et le `ELSIF` en dessous
-- retirait la cle a chaque ecriture : sur un espace reel, 4 pages portaient une
-- icone dans leur document et 0 dans l'index.
--
-- L'index garde une chaine nue parce que c'est ce qui la dessine : la sidebar
-- distingue un emoji d'une URL dans la meme chaine (isImageIcon,
-- src/shell/page-icon.ts). Une forme inconnue ne donne rien, pour que le JSON
-- ne s'affiche pas a la place du glyphe.
--
-- La conversion est une fonction, pas une condition recopiee : c'est en la
-- repetant que la 34 a pu diverger entre son trigger et son rattrapage.
CREATE OR REPLACE FUNCTION page_icon_string(icon jsonb) RETURNS jsonb
  LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE
    WHEN jsonb_typeof(icon) = 'string' THEN icon
    WHEN icon->>'type' = 'emoji' AND jsonb_typeof(icon->'value') = 'string' THEN icon->'value'
    WHEN icon->>'type' = 'image' AND jsonb_typeof(icon->'url') = 'string' THEN icon->'url'
  END $$;
CREATE OR REPLACE FUNCTION derive_page_metadata() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE drawn jsonb;
BEGIN
  IF jsonb_typeof(NEW.content) <> 'object' THEN RETURN NEW; END IF;
  -- Un document sans titre ne vide pas l'index: il n'a rien a dire.
  IF jsonb_typeof(NEW.content->'title') = 'string' THEN
    NEW.metadata := jsonb_set(NEW.metadata,'{title}',NEW.content->'title');
  END IF;
  drawn := page_icon_string(NEW.content->'icon');
  IF drawn IS NOT NULL THEN
    NEW.metadata := jsonb_set(NEW.metadata,'{icon}',drawn);
  ELSIF jsonb_typeof(NEW.content->'blocks') = 'array' THEN
    -- Un emoji retire disparait de la cle: l'absence est l'information, et elle
    -- ne vaut que pour un document complet (il a ses blocs). Le titre, lui,
    -- n'est jamais efface ainsi: vider l'index ferait perdre le nom dans la
    -- sidebar d'un document qui n'en porte simplement pas.
    NEW.metadata := NEW.metadata - 'icon';
  END IF;
  RETURN NEW;
END $$;
DO $$ BEGIN
  IF NOT EXISTS (SELECT FROM schema_migrations WHERE version=35) THEN
    -- Rattrapage : les icones que la 34 n'a jamais su lire entrent dans l'index.
    UPDATE pages SET metadata=jsonb_set(metadata,'{icon}',page_icon_string(content->'icon'))
      WHERE page_icon_string(content->'icon') IS NOT NULL
        AND metadata->'icon' IS DISTINCT FROM page_icon_string(content->'icon');
    -- Et celles qu'elle a laissees derriere un document qui n'en a plus sortent.
    UPDATE pages SET metadata=metadata-'icon'
      WHERE metadata ? 'icon'
        AND page_icon_string(content->'icon') IS NULL
        AND jsonb_typeof(content->'blocks')='array';
    INSERT INTO schema_migrations(version) VALUES(35);
  END IF;
END $$;

-- Migration 36 : ce que l'administrateur d'un espace permet a ses membres.
--
-- Le serveur n'y connait aucun nom de capacite : il range des paires
-- nom/booleen, et le registre du client ignore de lui-meme ce qu'il ne
-- reconnait pas. Ajouter une capacite ne demande donc rien ici, et un serveur
-- plus ancien qu'un client continue de servir. Un objet vide, le defaut, veut
-- dire que l'espace n'a d'avis sur rien.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM schema_migrations WHERE version=36) THEN
    ALTER TABLE workspaces ADD COLUMN IF NOT EXISTS capabilities jsonb NOT NULL DEFAULT '{}'::jsonb;
    INSERT INTO schema_migrations(version) VALUES(36);
  END IF;
END $$;

-- Migration 37 : l'apercu d'un lien, demande une fois pour tout le monde.
--
-- La galerie montre chaque lien ecrit dans les pages ; demander son titre et
-- son image au site a chaque affichage referait des centaines de requetes
-- sortantes. Un apercu ne depend que de l'URL, pas de qui la regarde : une
-- ligne par URL. ok=false retient un site qui n'en donne pas, pour ne pas le
-- redemander a chaque passage.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM schema_migrations WHERE version=37) THEN
    CREATE TABLE IF NOT EXISTS link_previews(
      url text PRIMARY KEY,
      ok boolean NOT NULL,
      title text, description text, image text, favicon text, domain text,
      fetched_at timestamptz NOT NULL DEFAULT now()
    );
    INSERT INTO schema_migrations(version) VALUES(37);
  END IF;
END $$;

-- Migration 38 : une ligne qui dit ce qu'est une page, sans l'ouvrir.
--
-- Un agent qui cherche parmi des centaines de pages n'a que leurs titres ; il
-- ouvre au hasard. Deux cles dans l'index :
--   `summary` : ecrit expres par un agent (blok_update_page_summary). Le
--               document n'y touche jamais.
--   `excerpt` : derive ici, a chaque ecriture du document, des premiers
--               paragraphes. Aucune IA.
-- Deux cles plutot qu'une avec un drapeau : l'automatique ne peut pas ecraser
-- l'ecrit, par construction. Une page scellee perd les deux : elles diraient
-- en clair ce que l'enveloppe chiffre.
CREATE OR REPLACE FUNCTION page_excerpt(content jsonb) RETURNS text
  LANGUAGE sql IMMUTABLE AS $$
  WITH said AS (
    SELECT ord, btrim(regexp_replace(replace(replace(regexp_replace(
      CASE jsonb_typeof(b->'data'->'text')
        WHEN 'string' THEN b->'data'->>'text'
        -- Le texte riche est une liste de segments ; ils forment une seule ligne.
        WHEN 'array' THEN (SELECT string_agg(seg->>'text','' ORDER BY seat)
          FROM jsonb_array_elements(b->'data'->'text') WITH ORDINALITY AS segs(seg,seat)
          WHERE jsonb_typeof(seg)='object')
      END, '<[^>]*>', ' ', 'g'), '&nbsp;', ' '), '&amp;', '&'), '\s+', ' ', 'g')) AS line
    FROM jsonb_array_elements(CASE WHEN jsonb_typeof(content->'blocks')='array'
      THEN content->'blocks' ELSE '[]' END) WITH ORDINALITY AS blocks(b,ord)
    -- Ce qui se lit comme du texte suivi. Un titre de section nomme, il ne resume pas.
    WHERE b->>'type' IN ('paragraph','list','quote','toggle')
  ), opening AS (
    SELECT string_agg(line,' ' ORDER BY ord) AS text
    FROM (SELECT ord,line FROM said WHERE line <> '' ORDER BY ord LIMIT 3) firsts
  )
  SELECT CASE WHEN char_length(text) <= 160 THEN text
    -- Coupe sur un mot : 159 caracteres au plus, puis l'ellipse.
    ELSE rtrim(regexp_replace(left(text,159),'\s+\S*$','')) || '…' END
  FROM opening WHERE text <> ''
$$;
CREATE OR REPLACE FUNCTION derive_page_metadata() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE drawn jsonb; opening text;
BEGIN
  IF jsonb_typeof(NEW.content) <> 'object' THEN RETURN NEW; END IF;
  -- Un document sans titre ne vide pas l'index: il n'a rien a dire.
  IF jsonb_typeof(NEW.content->'title') = 'string' THEN
    NEW.metadata := jsonb_set(NEW.metadata,'{title}',NEW.content->'title');
  END IF;
  drawn := page_icon_string(NEW.content->'icon');
  IF drawn IS NOT NULL THEN
    NEW.metadata := jsonb_set(NEW.metadata,'{icon}',drawn);
  ELSIF jsonb_typeof(NEW.content->'blocks') = 'array' THEN
    -- Un emoji retire disparait de la cle: l'absence est l'information, et elle
    -- ne vaut que pour un document complet (il a ses blocs). Le titre, lui,
    -- n'est jamais efface ainsi: vider l'index ferait perdre le nom dans la
    -- sidebar d'un document qui n'en porte simplement pas.
    NEW.metadata := NEW.metadata - 'icon';
  END IF;
  IF NEW.content ? 'sealed' THEN
    NEW.metadata := NEW.metadata - 'summary' - 'excerpt';
  ELSIF jsonb_typeof(NEW.content->'blocks') = 'array' THEN
    opening := page_excerpt(NEW.content);
    NEW.metadata := CASE WHEN opening IS NULL THEN NEW.metadata - 'excerpt'
      ELSE jsonb_set(NEW.metadata,'{excerpt}',to_jsonb(opening)) END;
  END IF;
  RETURN NEW;
END $$;
DO $$ BEGIN
  IF NOT EXISTS (SELECT FROM schema_migrations WHERE version=38) THEN
    -- Rattrapage. UPDATE de metadata seule : ni la room, ni l'index lexical, ni
    -- les embeddings ne s'en emeuvent (leurs triggers regardent le titre).
    UPDATE pages SET metadata=jsonb_set(metadata,'{excerpt}',to_jsonb(page_excerpt(content)))
      WHERE jsonb_typeof(content)='object' AND NOT content ? 'sealed'
        AND page_excerpt(content) IS NOT NULL
        AND metadata->>'excerpt' IS DISTINCT FROM page_excerpt(content);
    INSERT INTO schema_migrations(version) VALUES(38);
  END IF;
END $$;

-- Migration 39 : un partage de page prévient son destinataire.
--
-- Une notification `page_shared` naît dans la transaction qui ajoute un partage
-- ou en hausse le niveau (apps/service-node/src/shell/page-sharing.ts). Elle
-- garde le niveau accordé ; le titre se relit à l'affichage, et une page scellée
-- n'en livre aucun.
DO $$ BEGIN
  IF NOT EXISTS (SELECT FROM schema_migrations WHERE version=39) THEN
    ALTER TABLE workspace_notifications ADD COLUMN share_level text CHECK (share_level IN ('view','edit','full'));
    ALTER TABLE workspace_notifications DROP CONSTRAINT workspace_notifications_type_check;
    ALTER TABLE workspace_notifications ADD CONSTRAINT workspace_notifications_type_check CHECK (
      (type='calendar_proposal' AND proposal_event_id IS NOT NULL AND proposed_start IS NOT NULL AND actor_id IS NOT NULL
       AND event_id IS NULL AND page_id IS NULL AND comment_id IS NULL AND share_level IS NULL)
      OR (type='page_shared' AND page_id IS NOT NULL AND actor_id IS NOT NULL AND share_level IS NOT NULL
       AND comment_id IS NULL AND event_id IS NULL AND proposal_event_id IS NULL AND proposed_start IS NULL)
      OR (proposal_event_id IS NULL AND proposed_start IS NULL AND share_level IS NULL AND (
        (type IN ('join_requested','join_approved','join_rejected') AND actor_id IS NOT NULL AND page_id IS NULL AND comment_id IS NULL AND event_id IS NULL)
        OR (type IN ('comment_mention','comment_reply') AND page_id IS NOT NULL AND comment_id IS NOT NULL AND event_id IS NULL)
        OR (type IN ('calendar_invitation','calendar_response','calendar_proposal_accepted','calendar_proposal_declined')
            AND event_id IS NOT NULL AND page_id IS NULL AND comment_id IS NULL)
      ))
    );
    INSERT INTO schema_migrations(version) VALUES(39);
  END IF;
END $$;

-- Migration 40 : une mention de personne dans le texte d'une page prévient la personne.
--
-- Une notification `page_mention` naît quand la sauvegarde d'une page fait apparaître
-- `data-blok-person-id` dans un bloc (apps/service-node/src/shell/comment-notifications.ts).
-- block_id est le bloc qui mentionne : une personne n'est prévenue qu'une fois par bloc.
DO $$ BEGIN
  IF NOT EXISTS (SELECT FROM schema_migrations WHERE version=40) THEN
    ALTER TABLE workspace_notifications ADD COLUMN block_id text;
    CREATE UNIQUE INDEX workspace_notifications_block_recipient
      ON workspace_notifications(page_id,block_id,recipient_id) WHERE block_id IS NOT NULL;
    ALTER TABLE workspace_notifications DROP CONSTRAINT workspace_notifications_type_check;
    ALTER TABLE workspace_notifications ADD CONSTRAINT workspace_notifications_type_check CHECK (
      (type='page_mention' AND page_id IS NOT NULL AND block_id IS NOT NULL
       AND comment_id IS NULL AND event_id IS NULL AND proposal_event_id IS NULL AND proposed_start IS NULL AND share_level IS NULL)
      OR (block_id IS NULL AND (
        (type='calendar_proposal' AND proposal_event_id IS NOT NULL AND proposed_start IS NOT NULL AND actor_id IS NOT NULL
         AND event_id IS NULL AND page_id IS NULL AND comment_id IS NULL AND share_level IS NULL)
        OR (type='page_shared' AND page_id IS NOT NULL AND actor_id IS NOT NULL AND share_level IS NOT NULL
         AND comment_id IS NULL AND event_id IS NULL AND proposal_event_id IS NULL AND proposed_start IS NULL)
        OR (proposal_event_id IS NULL AND proposed_start IS NULL AND share_level IS NULL AND (
          (type IN ('join_requested','join_approved','join_rejected') AND actor_id IS NOT NULL AND page_id IS NULL AND comment_id IS NULL AND event_id IS NULL)
          OR (type IN ('comment_mention','comment_reply') AND page_id IS NOT NULL AND comment_id IS NOT NULL AND event_id IS NULL)
          OR (type IN ('calendar_invitation','calendar_response','calendar_proposal_accepted','calendar_proposal_declined')
              AND event_id IS NOT NULL AND page_id IS NULL AND comment_id IS NULL)
        ))
      ))
    );
    INSERT INTO schema_migrations(version) VALUES(40);
  END IF;
END $$;
