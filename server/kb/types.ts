// Contract for the knowledge layer (Library). The harness and other features only use these.
import type { DataClass } from '../config.ts';

export interface Passage {
  chunkId: string;
  docId: string;
  title: string;
  collection: string;
  text: string;
  locator: { page?: number; section?: string; start?: number; end?: number; t?: number; label: string };
  classification: DataClass;
  version?: string | null;
  validFrom?: string | null;
  validTo?: string | null;
  lang?: string | null;
  score: number;
  why?: { bm25?: number; vector?: number; rank?: number; keywordRank?: number; vectorRank?: number; related?: boolean; table?: boolean; coverage?: number }; // for the "why this result" tooltip
  heading?: string | null; // section heading, e.g. "4.2 Senior citizens"
  kind?: string; // md | txt | pdf | docx | csv | vtt | image
  href?: string; // #/library/doc/<id>?chunk=<chunkId>
}

export interface SearchOptions {
  k?: number;
  collection?: string | null;
  deskId?: string | null;
  mode?: 'hybrid' | 'keyword' | 'semantic';
  /** Only documents valid on this date (ISO). Defaults to today. */
  asOf?: string | null;
}
