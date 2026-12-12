/**
 * Raw payload shapes the ingestion reads, trimmed to the fields it uses.
 * Every field is optional on purpose: real sites return nulls and omit fields,
 * and the mapping code must cope with all of it.
 */

import type { DocType, IsoDate, OrgGraph, Priority } from '../../engine/types';

export interface JiraUserRaw {
  accountId?: string | null;
  displayName?: string | null;
  /** 'atlassian' for people, 'app' for apps and Rovo agents, 'customer' for portal customers. */
  accountType?: string | null;
  active?: boolean | null;
}

export interface JiraLinkedIssueRaw {
  id?: string;
  key?: string;
  fields?: { status?: { statusCategory?: { key?: string } | null } | null } | null;
}

export interface JiraIssueLinkRaw {
  id?: string;
  type?: { name?: string; inward?: string; outward?: string } | null;
  /** Present when the relation reads "<this issue> <type.inward> <inwardIssue>", e.g. "is blocked by". */
  inwardIssue?: JiraLinkedIssueRaw | null;
  /** Present when the relation reads "<this issue> <type.outward> <outwardIssue>", e.g. "blocks". */
  outwardIssue?: JiraLinkedIssueRaw | null;
}

export interface JiraIssueFieldsRaw {
  summary?: string | null;
  issuetype?: { name?: string; hierarchyLevel?: number | null; subtask?: boolean | null } | null;
  status?: { name?: string | null; statusCategory?: { key?: string | null } | null } | null;
  assignee?: JiraUserRaw | null;
  reporter?: JiraUserRaw | null;
  priority?: { name?: string | null } | null;
  duedate?: string | null;
  created?: string | null;
  updated?: string | null;
  parent?: { id?: string; key?: string; fields?: { issuetype?: { hierarchyLevel?: number | null } | null } | null } | null;
  issuelinks?: JiraIssueLinkRaw[] | null;
  labels?: string[] | null;
  components?: Array<{ name?: string | null }> | null;
  fixVersions?: Array<{ id?: string; name?: string | null; releaseDate?: string | null; released?: boolean | null }> | null;
  timetracking?: { remainingEstimateSeconds?: number | null } | null;
}

export interface JiraIssueRaw {
  id: string;
  key: string;
  fields?: JiraIssueFieldsRaw | null;
}

export interface RemoteLinkRaw {
  id?: number;
  globalId?: string | null;
  application?: { type?: string | null; name?: string | null } | null;
  object?: { url?: string | null; title?: string | null } | null;
}

export interface PageRaw {
  id: string;
  title?: string | null;
  spaceId?: string | null;
  status?: string | null;
  authorId?: string | null;
  ownerId?: string | null;
  createdAt?: string | null;
  version?: { number?: number | null; authorId?: string | null; createdAt?: string | null } | null;
  _links?: { webui?: string | null } | null;
}

export interface PageVersionRaw {
  number?: number | null;
  authorId?: string | null;
  createdAt?: string | null;
}

export interface PageBundle {
  page: PageRaw;
  versions: PageVersionRaw[];
  spaceKey?: string | null;
}

export interface GraphTeamRaw {
  /** Team ARI, `ari:cloud:identity::team/<uuid>`. */
  id: string;
  displayName?: string | null;
}

export interface GraphGoalRaw {
  /** Goal ARI. */
  id: string;
  key?: string | null;
  name?: string | null;
  url?: string | null;
  dueDateEndedAt?: string | null;
  owner?: { id?: string | null; name?: string | null } | null;
}

/** What Teamwork Graph added on top of REST. Every part may be empty. */
export interface Enrichment {
  /** ok = every query answered; partial = some did; unavailable = none did; skipped = not asked. */
  status: 'ok' | 'partial' | 'unavailable' | 'skipped';
  /** Teams per person, keyed by Atlassian account id. A missing key means "not answered", not "no teams". */
  teamsByAccount: Record<string, GraphTeamRaw[]>;
  /** Goals linked to a Jira work item, keyed by numeric issue id. */
  goalsByIssueId: Record<string, GraphGoalRaw[]>;
  /** Teams linked to the Jira project. */
  projectTeams: GraphTeamRaw[];
  queries: { asked: number; answered: number; attempts: number; rateLimited: number };
  /** Set when the data came from the KVS cache instead of a live answer. */
  cachedAt?: string | null;
}

// ---------------------------------------------------------------------------
// Demo overlay: what the seeder knows that Jira and Confluence cannot hold.
// ---------------------------------------------------------------------------

export interface OverlayPersona {
  demoKey: string;
  name: string;
  role: string;
  team: string;
  capacityDaysPerWeek: number;
  baseLoadDaysPerWeek: number;
  /** The real site user playing this persona; null = a fictional person kept only in app storage. */
  accountId: string | null;
  /** Display name of that real user, for messages. */
  mappedName: string | null;
}

export interface OverlayIssue {
  demoKey: string;
  key: string;
  kind: 'epic' | 'issue';
  remainingEffortDays?: number | null;
  component?: string | null;
  startDate?: IsoDate | null;
  /** Demo team that owns the epic. */
  team?: string | null;
  /** Demo goals an epic supports. */
  goals?: string[];
  /** Persona who owns (epic) or is assigned (issue) when that persona is fictional. */
  fictionalOwner?: string | null;
}

export interface OverlayPage {
  demoKey: string;
  docType: DocType;
  priority: Priority;
  owner: string;
  team: string;
  /** Demo keys of the epics or issues the page documents. */
  documents: string[];
  contributors: Array<{ persona: string; weight: number; lastActivity: IsoDate }>;
  lastModified: IsoDate;
  lastOwnerReview: IsoDate | null;
}

export interface SeedOverlay {
  personas: OverlayPersona[];
  teams: Array<{ demoKey: string; name: string }>;
  goals: Array<{ demoKey: string; key: string; name: string; owner: string; priority: Priority; targetDate: IsoDate }>;
  /** Keyed by Jira issue id. */
  issues: Record<string, OverlayIssue>;
  /** Keyed by Confluence page id. */
  pages: Record<string, OverlayPage>;
  activity: Array<{ persona: string; target: string; weight: number; lastActivity: IsoDate }>;
}

export interface IngestInput {
  /** "Today", YYYY-MM-DD. */
  referenceDate: IsoDate;
  siteUrl: string;
  projectKey: string;
  projectName?: string | null;
  issues: JiraIssueRaw[];
  /** Every user we have details for (assignable users, plus looked-up page authors). */
  users: JiraUserRaw[];
  /** Jira remote links, keyed by issue id. */
  remoteLinks: Record<string, RemoteLinkRaw[]>;
  pages: PageBundle[];
  enrichment: Enrichment | null;
  overlay: SeedOverlay | null;
  /** true when the issue search stopped at the cap. */
  truncated?: boolean;
}

export interface PersonRef {
  nodeId: string;
  accountId: string | null;
  name: string;
  /** true for a demo persona with no real account behind it. */
  fictional: boolean;
  /** Demo persona this person plays, when the project holds the practice org. */
  personaKey?: string | null;
}

export interface IngestStats {
  issues: number;
  epics: number;
  people: number;
  docs: number;
  teams: number;
  goals: number;
  edges: number;
  bySource: Record<string, number>;
}

export interface IngestOutput {
  graph: OrgGraph;
  warnings: string[];
  people: PersonRef[];
  /** demo key -> node id, for translating demo presets. Empty without an overlay. */
  demoIds: Record<string, string>;
  stats: IngestStats;
}
