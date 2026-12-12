/**
 * Who turns a passage into a vector, and where those vectors live.
 *
 * A vector is only comparable to one from the same projection, even at the same dimension. pgvector
 * also fixes the dimension in the column, so each dimension gets its own table: OpenAI keeps
 * `page_chunks` at 1536, the model that runs on the Mac writes `page_chunks_1024`.
 */
export type EmbeddingProvider = 'openai' | 'local';
export type EmbeddingChoice = EmbeddingProvider | 'off';

export interface EmbeddingProfile {
  provider: EmbeddingProvider;
  model: string;
  /** Model, dimension and text recipe. A page read under another projection is re-read. */
  projection: string;
  /** Earlier recipes whose vectors may be reused when the exact input digest matches. */
  compatible: string[];
  table: 'page_chunks' | 'page_chunks_1024';
  dimensions: number;
  /** Rank alone always returns a neighbour. Calibrated per model on French workspace questions. */
  minSimilarity: number;
}

const OPENAI = 'text-embedding-3-small';
// The weights are pinned by digest: another quantization is another space.
const LOCAL = 'qwen3-embedding-0.6b-q8_0@06507c7b';

// v2 reads a row's columns by name, carries each chunk's trail and section, and names a cited page.
// v3 records which other pages supplied titles and only embeds workspace-visible ancestor names.
// v4 ignores cached display fields in a page-link block. Only the resolved target supplies a title.
export const PROFILES: Record<EmbeddingProvider, EmbeddingProfile> = {
  openai: {
    provider: 'openai', model: OPENAI, projection: OPENAI + ':1536:v4',
    compatible: [OPENAI + ':1536:v4', OPENAI + ':1536:v3', OPENAI + ':1536:v2'],
    table: 'page_chunks', dimensions: 1536, minSimilarity: 0.4,
  },
  local: {
    provider: 'local', model: LOCAL, projection: LOCAL + ':1024:v4', compatible: [LOCAL + ':1024:v4'],
    // Measured on 20 French pages (Dec. 2026): answers scored 0.54–0.72, an unrelated question 0.34,
    // and a short list page drew 0.43–0.52 from everything.
    table: 'page_chunks_1024', dimensions: 1024, minSimilarity: 0.45,
  },
};

export const CHUNK_TABLES = ['page_chunks', 'page_chunks_1024'] as const;

/** Qwen3-Embedding reads a question with this instruction and a passage as it is. */
export const LOCAL_QUERY_PREFIX = 'Instruct: Given a question, retrieve passages that answer it.\nQuery: ';
