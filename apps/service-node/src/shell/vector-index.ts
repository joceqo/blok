import type { PgPool } from '../db/pool.ts';
import { PROFILES } from './embedding-profiles.ts';

/**
 * L'index vectoriel des pages : une ligne par morceau de document.
 *
 * Il vit à côté du schéma canonique, pas dedans, parce qu'il dépend d'une extension que toutes les
 * installations n'ont pas. Une instance sans pgvector démarre normalement et garde la recherche
 * lexicale ; elle perd seulement la recherche par le sens.
 *
 * `page_version` porte la fraîcheur : `pages.version` existe déjà, donc on sait qu'un morceau est
 * périmé sans rien recalculer. `model` porte la génération d'embedding : changer de modèle ne
 * mélange pas des vecteurs incomparables, il suffit d'indexer sous un nouveau nom puis de basculer.
 */
const table = (name: string, dimensions: number) => `CREATE TABLE IF NOT EXISTS ${name}(
  id text PRIMARY KEY,
  page_id text NOT NULL REFERENCES pages(id) ON DELETE CASCADE,
  workspace_id text NOT NULL REFERENCES workspaces(id),
  chunk_index int NOT NULL,
  text text NOT NULL,
  block_ids text[] NOT NULL DEFAULT '{}',
  embedding vector(${dimensions}),
  model text NOT NULL,
  page_version bigint NOT NULL,
  -- Fingerprint of the exact text sent to the model, so an unchanged passage is never paid twice.
  digest text,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(page_id, model, chunk_index)
)`;

// Une page se réindexe d'un bloc : on supprime puis on réinsère ses morceaux.
const byPage = (name: string) => `CREATE INDEX IF NOT EXISTS ${name}_page ON ${name}(page_id, model)`;
// La recherche filtre d'abord sur l'espace, puis classe par distance.
const byWorkspace = (name: string) => `CREATE INDEX IF NOT EXISTS ${name}_workspace ON ${name}(workspace_id, model)`;

/**
 * Prépare l'index vectoriel si l'extension est disponible.
 * @param projection La recette en cours — modèle, dimension et version de la projection. Une page
 *   lue sous une autre est en retard : elle ne répond plus du tout, puisqu'une recherche ne
 *   retient que le profil courant. La file s'en souvient pour les rattraper une à une.
 * @returns `true` quand la recherche par le sens peut servir, `false` quand l'instance s'en passe.
 */
export async function ensureVectorIndex(pool: Pick<PgPool, 'query'>, projection: string = PROFILES.openai.projection,
  localProjection: string = PROFILES.local.projection): Promise<boolean> {
  try {
    await pool.query('CREATE EXTENSION IF NOT EXISTS vector');
  } catch {
    // Pas de pgvector : l'instance reste en recherche lexicale, sans incident.
    return false;
  }
  // pgvector fige la dimension dans la colonne : une table par dimension. OpenAI garde la sienne,
  // le modèle qui tourne sur le Mac écrit en 1024.
  for (const { table: name, dimensions } of Object.values(PROFILES)) {
    await pool.query(table(name, dimensions));
    // Existing installations get the fingerprint column; their rows simply refill on next read.
    await pool.query(`ALTER TABLE ${name} ADD COLUMN IF NOT EXISTS digest text`);
    await pool.query(byPage(name));
    await pool.query(byWorkspace(name));
  }
  // Le fournisseur choisi par l'espace. Sans ligne, l'ancien interrupteur de la clé OpenAI décide.
  await pool.query(`
    CREATE TABLE IF NOT EXISTS workspace_embeddings(
      workspace_id text PRIMARY KEY REFERENCES workspaces(id) ON DELETE CASCADE,
      provider text NOT NULL CHECK (provider IN ('off','openai','local')),
      changed_at timestamptz NOT NULL DEFAULT now()
    );
    -- Les espaces dont l'index peut tourner : OpenAI demande la clé partagée, le Mac rien.
    CREATE OR REPLACE VIEW embedding_providers AS
      SELECT w.id AS workspace_id, c.provider, k.encrypted_key FROM workspaces w
      LEFT JOIN workspace_embeddings e ON e.workspace_id=w.id
      LEFT JOIN ai_credentials k ON k.owner_id=w.id AND k.scope='workspace'
      CROSS JOIN LATERAL (SELECT coalesce(e.provider,
        CASE WHEN k.embeddings_enabled THEN 'openai' ELSE 'off' END) AS provider) c
      WHERE c.provider='local' OR (c.provider='openai' AND k.encrypted_key IS NOT NULL);
  `);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS page_embedding_jobs (
      page_id text PRIMARY KEY REFERENCES pages(id) ON DELETE CASCADE,
      due_at timestamptz DEFAULT now(), lease uuid, attempts integer NOT NULL DEFAULT 0
    );
    ALTER TABLE page_embedding_jobs ADD COLUMN IF NOT EXISTS model text;
    ALTER TABLE page_embedding_jobs ADD COLUMN IF NOT EXISTS title_sources text[] NOT NULL DEFAULT '{}';
    -- Find links in the saved document even while its first embedding is in flight.
    CREATE INDEX IF NOT EXISTS embedding_page_links ON pages USING gin
      (jsonb_path_query_array(content,'$.blocks[*].data.pageId'))
      WHERE NOT deleted AND NOT trashed AND content @? '$.blocks[*].data.pageId';
    CREATE INDEX IF NOT EXISTS embedding_page_parents ON pages(workspace_id,(metadata->>'parentId'));
    CREATE INDEX IF NOT EXISTS page_embedding_due ON page_embedding_jobs(due_at) WHERE due_at IS NOT NULL;
    CREATE OR REPLACE FUNCTION queue_page_embedding() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
      IF NEW.deleted OR NEW.trashed THEN
        DELETE FROM page_chunks WHERE page_id=NEW.id;
        DELETE FROM page_chunks_1024 WHERE page_id=NEW.id;
        DELETE FROM page_embedding_jobs WHERE page_id=NEW.id;
        RETURN NULL;
      END IF;
      INSERT INTO page_embedding_jobs(page_id) VALUES(NEW.id) ON CONFLICT(page_id)
        DO UPDATE SET due_at=now(), lease=NULL, attempts=0;
      RETURN NULL;
    END $$;
    CREATE OR REPLACE TRIGGER queue_embedding_insert AFTER INSERT ON pages
      FOR EACH ROW EXECUTE FUNCTION queue_page_embedding();
    CREATE OR REPLACE TRIGGER queue_embedding_update AFTER UPDATE OF content,metadata,version,trashed,deleted ON pages
      FOR EACH ROW WHEN (OLD.version IS DISTINCT FROM NEW.version OR OLD.content IS DISTINCT FROM NEW.content
        OR OLD.metadata->>'title' IS DISTINCT FROM NEW.metadata->>'title'
        OR OLD.metadata->>'parentId' IS DISTINCT FROM NEW.metadata->>'parentId'
        OR OLD.trashed IS DISTINCT FROM NEW.trashed OR OLD.deleted IS DISTINCT FROM NEW.deleted)
      EXECUTE FUNCTION queue_page_embedding();
    CREATE OR REPLACE FUNCTION invalidate_embedding_titles() RETURNS trigger LANGUAGE plpgsql AS $$
    DECLARE root text; space text;
    BEGIN
      IF TG_OP='DELETE' THEN root := OLD.id; space := OLD.workspace_id;
      ELSE root := NEW.id; space := NEW.workspace_id;
      END IF;
      -- Descendants inherit visibility or carry the breadcrumb. External referers can
      -- point at the changed page OR a descendant. Invalidate both in the edit transaction.
      WITH RECURSIVE affected(id) AS (
        SELECT root UNION
        SELECT p.id FROM pages p JOIN affected a ON p.metadata->>'parentId'=a.id
          WHERE p.workspace_id=space
      ), dependents AS (
        SELECT id FROM affected UNION
        SELECT p.id FROM pages p WHERE p.workspace_id=space AND NOT p.deleted AND NOT p.trashed
          AND p.content @? '$.blocks[*].data.pageId'
          AND jsonb_path_query_array(p.content,'$.blocks[*].data.pageId') ?| ARRAY(SELECT id FROM affected)
      )
      UPDATE page_embedding_jobs SET due_at=now(),lease=NULL,attempts=0
        WHERE page_id IN (SELECT id FROM dependents);
      RETURN NULL;
    END $$;
    CREATE OR REPLACE TRIGGER embedding_titles_added_removed AFTER INSERT OR DELETE ON pages
      FOR EACH ROW EXECUTE FUNCTION invalidate_embedding_titles();
    CREATE OR REPLACE TRIGGER embedding_titles_changed AFTER UPDATE OF metadata,visibility,trashed,deleted ON pages
      FOR EACH ROW WHEN (OLD.metadata->>'title' IS DISTINCT FROM NEW.metadata->>'title'
        OR OLD.metadata->>'parentId' IS DISTINCT FROM NEW.metadata->>'parentId'
        OR OLD.visibility IS DISTINCT FROM NEW.visibility
        OR OLD.trashed IS DISTINCT FROM NEW.trashed OR OLD.deleted IS DISTINCT FROM NEW.deleted)
      EXECUTE FUNCTION invalidate_embedding_titles();
    INSERT INTO page_embedding_jobs(page_id) SELECT id FROM pages WHERE NOT deleted AND NOT trashed
      ON CONFLICT DO NOTHING
  `);
  // Pages read under an older recipe. Marked due, not rebuilt here: the worker takes them one at
  // a time, so a recipe change costs a slow catch-up rather than a stall.
  // Each workspace against its own provider's recipe.
  await pool.query(
    `UPDATE page_embedding_jobs j SET due_at=now(), lease=NULL, attempts=0
     FROM pages p LEFT JOIN embedding_providers a ON a.workspace_id=p.workspace_id
     WHERE j.page_id=p.id AND j.due_at IS NULL
       AND j.model IS DISTINCT FROM CASE WHEN a.provider='local' THEN $2 ELSE $1 END`,
    [projection, localProjection],
  );
  return true;
}
