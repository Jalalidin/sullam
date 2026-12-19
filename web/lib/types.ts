// Shapes shared by the web app. Server-side equivalents live in server/*.
export type DataClass = 'public' | 'internal' | 'confidential' | 'secret';
export type Rung = 'watch' | 'suggest' | 'draft' | 'act';
export type Bilingual = { en?: string; ar?: string };

export interface User {
  id: string;
  email?: string;
  name: string;
  name_ar?: string;
  title?: string;
  title_ar?: string;
  roles: string[];
  groups: string[];
  clearance: DataClass;
  locale?: 'en' | 'ar';
}

export interface Me {
  user: User | null;
  tenant: { id: string; name: string; name_ar?: string };
  /** One person's own assistant, or a team's. Changes wording and what the sidebar shows first. */
  workspace?: { kind: 'personal' | 'team'; desks?: number; apps?: number };
  authMode: 'demo' | 'oidc' | 'both' | 'password';
  /** How people sign in here: pick a sample person (demo), email and password, single sign-on. */
  signIn?: { personas: boolean; password: boolean; sso?: boolean };
  /** True only on a demonstration installation (sample people and data). Demo-only controls hide when false. */
  demo?: boolean;
  /** True until the first administrator has been created. */
  setupNeeded?: boolean;
  /** First run on a server other computers can reach: the setup code from the server log is asked for. */
  setupCode?: boolean;
  hasPassword?: boolean;
  /** This person's account is linked to a single sign-on account. */
  ssoLinked?: boolean;
  /** Signed in with a temporary password an administrator set: a new one must be chosen first. */
  mustChangePassword?: boolean;
  desktop?: boolean;
  /** On the Mac app's own server: 'local' in its window, 'phone' on the owner's paired phone. Unset on a team server. */
  door?: 'local' | 'phone' | null;
  branding: { productName?: string; productName_ar?: string; tagline?: Bilingual; lead?: Bilingual; orgName?: string; orgName_ar?: string; accent?: string; attention?: string; logoText?: string; showPoweredBy?: boolean };
  terms: Record<string, Bilingual>;
  /** The pack's own examples (pack.yaml `examples:`); each falls back to neutral wording. */
  examples?: { ask?: Bilingual[]; routines?: (Bilingual & { short?: Bilingual })[]; routineHint?: Bilingual; stepPrompt?: Bilingual; reference?: string };
  emergency: { active: boolean; by?: string; at?: string; reason?: string; scope?: string };
  roles: Record<string, { en: string; ar: string; can: string[] }>;
  rungs: Record<Rung, Bilingual>;
  sso: { enabled: boolean; label?: string; label_ar?: string } | null;
  /** The organisation's AI-use notice, once an administrator has published one; shown until this person acknowledges it. */
  aiNotice?: AiNotice | null;
}

export interface AiNotice {
  version: number;
  en: string;
  ar: string;
  publishedAt: string;
  accepted: boolean;
  acceptedAt: string | null;
}

export interface Citation {
  n?: number;
  docId?: string;
  chunkId?: string;
  recordId?: string;
  title: string;
  locator?: string;
  snippet?: string;
  version?: string;
  classification?: string;
  url?: string;
  /** Set when the passage came from something attached to the conversation. */
  attachmentId?: string;
  part?: number;
  /** The web page a link attachment was read from. */
  external?: string;
  /** The file's place in a folder shared from this computer ("Documents/notes.md"). */
  local?: string;
  /** The document was withdrawn after this answer used it (issue 488). The quote is not repeated. */
  withdrawn?: boolean;
  /** Why this source is no longer the one to rely on: withdrawn, replaced, or a newer other language (issue 483, issue 488). */
  notice?: { en: string; ar: string };
  /** The version that replaced this one, when the reader may open it. No title, so a hidden document stays hidden. */
  replacedBy?: { id: string; version?: string | null; href: string };
  /** When this copy was read: the page fetched, the file added, the passage found. Older answers have none. */
  at?: string;
}

/** Something attached to a message (server/attachments/service.ts attachmentBrief). */
export interface AttachmentBrief {
  id: string;
  kind: 'file' | 'link' | 'text' | 'library';
  name: string;
  ext: string | null;
  mime: string | null;
  size: number | null;
  docKind: string | null;
  title: string | null;
  url: string | null;
  finalUrl: string | null;
  host: string | null;
  /** Where the file is in a folder shared from this computer, when Sullam read it from one. */
  local?: string | null;
  /** Sullam made it in the conversation (create_file). */
  made?: boolean;
  /** The class a made file took from the work that made it, when above Internal: marking it lower asks why. */
  inherited?: DataClass | null;
  /** Where it was saved in a shared folder ("Documents/Reports/plan.docx"), when it was. */
  saved?: string | null;
  classification: DataClass;
  libraryDoc: string | null;
  sent: boolean;
  threadId: string | null;
  summary: { pages: number | null; slides: number | null; sheets: number | null; rows: number | null; passages: number | null; width: number | null; height: number | null; truncated: boolean; rowsRead?: number | null; unread?: { notRead: number[]; failed: number[]; hard: number[]; off: boolean; picture: boolean } | null };
  previewUrl: string | null;
  href: string | null;
  createdAt?: string;
}

export interface SearchHit {
  kind: 'chat' | 'project' | 'desk' | 'document' | 'record' | 'routine' | 'job' | 'person' | 'module' | 'action' | 'skill';
  id: string;
  title: string;
  subtitle?: string;
  href: string;
  icon?: string;
  badge?: string;
  attention?: boolean;
}
