/**
 * Demo organisation: "Quillpond", an invented company launching an invented
 * paid plan ("Quillpond Pro") in Q1. Every company, product and person here is
 * made up for the demo.
 *
 * One blueprint is the single source of truth. `buildDemoOrg` turns it into an
 * `OrgGraph` for the engine; the Forge seeding code turns the same blueprint
 * into real Jira projects, issues, links and Confluence pages. Every date is a
 * business-day offset from `referenceDate`, so the demo never goes stale.
 */

import { addBusinessDaysIso } from '../engine/dates';
import { makeEdgeId } from '../engine/graph';
import type {
  DocType,
  EdgeType,
  GraphEdge,
  GraphNode,
  IsoDate,
  NodeId,
  OrgGraph,
  Priority,
  Shock,
  WorkStatus,
} from '../engine/types';

/** Label put on everything the demo seeding creates, so "Reset Demo Data" can find it again. */
export const DEMO_LABEL = 'blastradius-demo';
export const DEMO_COMPANY = 'Quillpond';

export interface DemoPersona {
  demoKey: NodeId;
  name: string;
  role: string;
  team: NodeId;
  capacityDaysPerWeek: number;
  baseLoadDaysPerWeek: number;
}

export interface DemoTeam {
  demoKey: NodeId;
  name: string;
}

export interface DemoProject {
  demoKey: string;
  /** Suggested Jira project key; the seeder may change it if the key is taken. */
  key: string;
  name: string;
  template: 'business';
  team: NodeId;
}

export interface DemoGoal {
  demoKey: NodeId;
  key: string;
  name: string;
  description: string;
  owner: NodeId;
  priority: Priority;
  targetDate: IsoDate;
}

export interface DemoEpic {
  demoKey: NodeId;
  projectKey: string;
  key: string;
  summary: string;
  description: string;
  owner: NodeId;
  team: NodeId;
  priority: Priority;
  status: WorkStatus;
  startDate: IsoDate;
  dueDate: IsoDate;
  goals: NodeId[];
  labels: string[];
}

export interface DemoIssue {
  demoKey: NodeId;
  projectKey: string;
  key: string;
  epic: NodeId;
  summary: string;
  description: string;
  assignee: NodeId;
  status: WorkStatus;
  priority: Priority;
  component: string;
  dueDate: IsoDate;
  remainingEffortDays: number;
  labels: string[];
}

export interface DemoLink {
  type: 'Blocks';
  /** The blocking issue. */
  from: NodeId;
  /** The issue that is blocked. */
  to: NodeId;
}

export interface DemoContribution {
  persona: NodeId;
  weight: number;
  lastActivity: IsoDate;
}

export interface DemoPage {
  demoKey: NodeId;
  spaceKey: string;
  title: string;
  docType: DocType;
  owner: NodeId;
  team: NodeId;
  priority: Priority;
  /** The epics or issues this page documents. */
  documents: NodeId[];
  contributors: DemoContribution[];
  lastModified: IsoDate;
  lastOwnerReview: IsoDate | null;
  labels: string[];
  /** Section headings for the page body the seeder writes. */
  outline: string[];
}

/** Past work on an epic or issue by somebody other than its assignee (comments, reviews, earlier tickets). */
export interface DemoActivity {
  persona: NodeId;
  target: NodeId;
  weight: number;
  lastActivity: IsoDate;
}

export interface DemoSeedBlueprint {
  label: typeof DEMO_LABEL;
  company: string;
  name: string;
  referenceDate: IsoDate;
  space: { key: string; name: string };
  personas: DemoPersona[];
  teams: DemoTeam[];
  projects: DemoProject[];
  goals: DemoGoal[];
  epics: DemoEpic[];
  issues: DemoIssue[];
  links: DemoLink[];
  pages: DemoPage[];
  activity: DemoActivity[];
}

export interface DemoPreset {
  id: string;
  name: string;
  description: string;
  shocks: Shock[];
}

const P = {
  priya: 'person:priya-raman',
  dana: 'person:dana-okafor',
  mateo: 'person:mateo-alvarez',
  lena: 'person:lena-fischer',
  tomas: 'person:tomas-novak',
  aisha: 'person:aisha-karimi',
  helena: 'person:helena-sorensen',
  kofi: 'person:kofi-mensah',
  yuki: 'person:yuki-tanaka',
  rafael: 'person:rafael-costa',
  ingrid: 'person:ingrid-olsen',
} as const;

const T = {
  marketing: 'team:marketing',
  ops: 'team:ops',
  legal: 'team:legal',
  product: 'team:product',
} as const;

const G = {
  launch: 'goal:pro-ga',
  signups: 'goal:launch-signups',
  ready: 'goal:day-one-readiness',
} as const;

const E = {
  campaign: 'epic:launch-campaign',
  brand: 'epic:brand-creative',
  pricing: 'epic:pricing-packaging',
  legal: 'epic:legal-compliance',
  web: 'epic:website-checkout',
  ops: 'epic:ops-support-readiness',
} as const;

const I = {
  pricingFinal: 'issue:finalize-pricing',
  packaging: 'issue:packaging-matrix',
  terms: 'issue:subscription-terms',
  claims: 'issue:approve-claims',
  dpa: 'issue:data-addendum',
  messaging: 'issue:launch-messaging',
  visuals: 'issue:visual-kit',
  emails: 'issue:email-sequence',
  press: 'issue:press-outreach',
  paid: 'issue:paid-campaign',
  goNoGo: 'issue:go-no-go',
  landing: 'issue:landing-page',
  checkout: 'issue:checkout-flow',
  dryRun: 'issue:fulfilment-dry-run',
  faq: 'issue:support-faq',
} as const;

const D = {
  launchPlan: 'doc:q1-launch-plan',
  messaging: 'doc:messaging-brief',
  pricing: 'doc:pricing-decision',
  legal: 'doc:compliance-checklist',
  brand: 'doc:brand-guidelines',
  runbook: 'doc:ops-runbook',
  web: 'doc:website-spec',
} as const;

/** Stable ids of the demo nodes, for presets, tests and the walkthrough. */
export const DEMO_IDS = { people: P, teams: T, goals: G, epics: E, issues: I, docs: D } as const;

/**
 * The demo org as a seeding blueprint. `referenceDate` is "today"; pass the
 * current date when seeding and the same date when building the graph.
 */
export function demoSeedBlueprint(referenceDate: IsoDate): DemoSeedBlueprint {
  /** A date `n` business days from the reference date (negative = in the past). */
  const d = (n: number): IsoDate => addBusinessDaysIso(referenceDate, n);
  const labels = [DEMO_LABEL];

  const personas: DemoPersona[] = [
    { demoKey: P.priya, name: 'Priya Raman', role: 'Launch Lead', team: T.marketing, capacityDaysPerWeek: 5, baseLoadDaysPerWeek: 1 },
    { demoKey: P.dana, name: 'Dana Okafor', role: 'Campaign Manager', team: T.marketing, capacityDaysPerWeek: 5, baseLoadDaysPerWeek: 1.5 },
    { demoKey: P.mateo, name: 'Mateo Alvarez', role: 'Content Lead', team: T.marketing, capacityDaysPerWeek: 5, baseLoadDaysPerWeek: 1 },
    { demoKey: P.lena, name: 'Lena Fischer', role: 'Brand Designer', team: T.marketing, capacityDaysPerWeek: 4, baseLoadDaysPerWeek: 0.5 },
    { demoKey: P.tomas, name: 'Tomas Novak', role: 'Operations Lead', team: T.ops, capacityDaysPerWeek: 5, baseLoadDaysPerWeek: 1.5 },
    { demoKey: P.aisha, name: 'Aisha Karimi', role: 'Support Operations Manager', team: T.ops, capacityDaysPerWeek: 5, baseLoadDaysPerWeek: 1 },
    { demoKey: P.helena, name: 'Helena Sorensen', role: 'Legal Counsel', team: T.legal, capacityDaysPerWeek: 5, baseLoadDaysPerWeek: 1.5 },
    { demoKey: P.kofi, name: 'Kofi Mensah', role: 'Contracts Paralegal', team: T.legal, capacityDaysPerWeek: 3, baseLoadDaysPerWeek: 0.5 },
    { demoKey: P.yuki, name: 'Yuki Tanaka', role: 'Product Manager', team: T.product, capacityDaysPerWeek: 5, baseLoadDaysPerWeek: 1.5 },
    { demoKey: P.rafael, name: 'Rafael Costa', role: 'Pricing Analyst', team: T.product, capacityDaysPerWeek: 5, baseLoadDaysPerWeek: 1 },
    { demoKey: P.ingrid, name: 'Ingrid Olsen', role: 'Web & Product Designer', team: T.product, capacityDaysPerWeek: 5, baseLoadDaysPerWeek: 0.5 },
  ];

  const teams: DemoTeam[] = [
    { demoKey: T.marketing, name: 'Marketing' },
    { demoKey: T.ops, name: 'Operations' },
    { demoKey: T.legal, name: 'Legal' },
    { demoKey: T.product, name: 'Product' },
  ];

  const projects: DemoProject[] = [
    { demoKey: 'project:marketing', key: 'QMK', name: 'Quillpond Marketing', template: 'business', team: T.marketing },
    { demoKey: 'project:ops', key: 'QOP', name: 'Quillpond Operations', template: 'business', team: T.ops },
    { demoKey: 'project:legal', key: 'QLG', name: 'Quillpond Legal', template: 'business', team: T.legal },
    { demoKey: 'project:product', key: 'QPD', name: 'Quillpond Product', template: 'business', team: T.product },
  ];

  const goals: DemoGoal[] = [
    {
      demoKey: G.launch,
      key: 'QP-G1',
      name: 'Quillpond Pro is generally available',
      description: 'The Pro plan can be bought by any customer, with approved pricing, terms and checkout.',
      owner: P.yuki,
      priority: 'critical',
      targetDate: d(31),
    },
    {
      demoKey: G.signups,
      key: 'QP-G2',
      name: '5,000 trial signups in launch week',
      description: 'The launch campaign, landing page and creative are live and driving trials.',
      owner: P.dana,
      priority: 'high',
      targetDate: d(33),
    },
    {
      demoKey: G.ready,
      key: 'QP-G3',
      name: 'Support and fulfilment ready on day one',
      description: 'Billing, fulfilment and the support team can handle Pro customers from the first order.',
      owner: P.tomas,
      priority: 'high',
      targetDate: d(22),
    },
  ];

  const epics: DemoEpic[] = [
    {
      demoKey: E.campaign,
      projectKey: 'QMK',
      key: 'QMK-1',
      summary: 'Launch Campaign',
      description: 'Messaging, email, press and paid activity for the Quillpond Pro launch, ending in the go / no-go call.',
      owner: P.priya,
      team: T.marketing,
      priority: 'critical',
      status: 'in_progress',
      startDate: d(-12),
      dueDate: d(31),
      goals: [G.launch, G.signups],
      labels,
    },
    {
      demoKey: E.brand,
      projectKey: 'QMK',
      key: 'QMK-2',
      summary: 'Brand & Creative Refresh',
      description: 'Visual identity and asset kit for the Pro launch.',
      owner: P.lena,
      team: T.marketing,
      priority: 'high',
      status: 'in_progress',
      startDate: d(-10),
      dueDate: d(12),
      goals: [G.signups],
      labels,
    },
    {
      demoKey: E.pricing,
      projectKey: 'QPD',
      key: 'QPD-1',
      summary: 'Pricing & Packaging',
      description: 'Decide the Pro price points and what each plan includes.',
      owner: P.yuki,
      team: T.product,
      priority: 'critical',
      status: 'in_progress',
      startDate: d(-15),
      dueDate: d(12),
      goals: [G.launch],
      labels,
    },
    {
      demoKey: E.legal,
      projectKey: 'QLG',
      key: 'QLG-1',
      summary: 'Legal & Compliance Review',
      description: 'Subscription terms, marketing claims and data processing for Pro customers.',
      owner: P.helena,
      team: T.legal,
      priority: 'critical',
      status: 'in_progress',
      startDate: d(-8),
      dueDate: d(18),
      goals: [G.launch],
      labels,
    },
    {
      demoKey: E.web,
      projectKey: 'QPD',
      key: 'QPD-2',
      summary: 'Launch Website & Checkout',
      description: 'Landing page, pricing page and checkout flow for the Pro plan.',
      owner: P.ingrid,
      team: T.product,
      priority: 'high',
      status: 'in_progress',
      startDate: d(-6),
      dueDate: d(24),
      goals: [G.launch, G.signups],
      labels,
    },
    {
      demoKey: E.ops,
      projectKey: 'QOP',
      key: 'QOP-1',
      summary: 'Ops & Support Readiness',
      description: 'Fulfilment, billing and support preparation for day one.',
      owner: P.tomas,
      team: T.ops,
      priority: 'high',
      status: 'todo',
      startDate: d(-4),
      dueDate: d(24),
      goals: [G.ready],
      labels,
    },
  ];

  const issue = (
    demoKey: NodeId,
    key: string,
    epic: NodeId,
    summary: string,
    assignee: NodeId,
    remainingEffortDays: number,
    due: number,
    priority: Priority,
    status: WorkStatus,
    component: string,
    description: string,
  ): DemoIssue => ({
    demoKey,
    projectKey: key.split('-')[0] as string,
    key,
    epic,
    summary,
    description,
    assignee,
    status,
    priority,
    component,
    dueDate: d(due),
    remainingEffortDays,
    labels,
  });

  const issues: DemoIssue[] = [
    issue(I.pricingFinal, 'QPD-3', E.pricing, 'Finalize Pro tier price points', P.rafael, 4, 6, 'critical', 'in_progress', 'Pricing',
      'Lock monthly and annual prices for Pro after the willingness-to-pay analysis.'),
    issue(I.packaging, 'QPD-4', E.pricing, 'Plan comparison and packaging matrix', P.yuki, 3, 12, 'high', 'todo', 'Pricing',
      'Define exactly which features sit in Free, Plus and Pro.'),
    issue(I.terms, 'QLG-2', E.legal, 'Draft Pro subscription terms', P.helena, 4, 8, 'critical', 'in_progress', 'Contracts',
      'Terms of service, renewal and refund wording for the Pro plan.'),
    issue(I.claims, 'QLG-3', E.legal, 'Approve launch marketing claims', P.helena, 3, 18, 'critical', 'todo', 'Compliance',
      'Legal sign-off on every claim used in launch messaging, email and press material.'),
    issue(I.dpa, 'QLG-4', E.legal, 'Data processing addendum for Pro customers', P.kofi, 4, 12, 'medium', 'in_progress', 'Contracts',
      'Addendum covering the extra data Pro features process.'),
    issue(I.messaging, 'QMK-3', E.campaign, 'Finalize launch messaging and positioning', P.priya, 6, 9, 'critical', 'in_progress', 'Messaging',
      'One positioning statement, three proof points and the tagline every launch asset is built on.'),
    issue(I.visuals, 'QMK-4', E.brand, 'Launch visual kit', P.lena, 6, 12, 'high', 'in_progress', 'Creative',
      'Hero imagery, social templates and email header for the Pro launch.'),
    issue(I.emails, 'QMK-5', E.campaign, 'Build launch email sequence', P.mateo, 6, 26, 'high', 'todo', 'Lifecycle',
      'Announcement, feature tour and upgrade-offer emails for existing customers.'),
    issue(I.press, 'QMK-6', E.campaign, 'Press and partner outreach kit', P.priya, 8, 27, 'high', 'todo', 'PR',
      'Press release, partner brief and embargoed briefings for launch day.'),
    issue(I.paid, 'QMK-7', E.campaign, 'Paid campaign setup', P.dana, 3, 18, 'medium', 'todo', 'Paid',
      'Search and social campaigns built on the approved messaging and visual kit.'),
    issue(I.goNoGo, 'QMK-8', E.campaign, 'Launch run-of-show and go / no-go', P.priya, 3, 31, 'critical', 'todo', 'Launch',
      'Final checklist review with every team and the launch-day run-of-show.'),
    issue(I.landing, 'QPD-5', E.web, 'Launch landing page', P.ingrid, 4, 18, 'high', 'todo', 'Web',
      'Landing page for Pro using the approved messaging and visual kit.'),
    issue(I.checkout, 'QPD-6', E.web, 'Pricing page and checkout flow', P.ingrid, 5, 24, 'critical', 'todo', 'Web',
      'Pricing page and upgrade checkout with the approved plans and terms.'),
    issue(I.dryRun, 'QOP-2', E.ops, 'Fulfilment and billing dry run', P.tomas, 5, 22, 'high', 'todo', 'Fulfilment',
      'End-to-end test order for every Pro plan through billing and fulfilment.'),
    issue(I.faq, 'QOP-3', E.ops, 'Support macros and launch FAQ', P.aisha, 4, 20, 'medium', 'todo', 'Support',
      'Support replies and public FAQ for Pro, based on the approved messaging and terms.'),
  ];

  const links: DemoLink[] = [
    { type: 'Blocks', from: I.pricingFinal, to: I.packaging },
    { type: 'Blocks', from: I.terms, to: I.claims },
    { type: 'Blocks', from: I.messaging, to: I.claims },
    { type: 'Blocks', from: I.claims, to: I.emails },
    { type: 'Blocks', from: I.claims, to: I.press },
    { type: 'Blocks', from: I.messaging, to: I.paid },
    { type: 'Blocks', from: I.visuals, to: I.paid },
    { type: 'Blocks', from: I.messaging, to: I.landing },
    { type: 'Blocks', from: I.visuals, to: I.landing },
    { type: 'Blocks', from: I.packaging, to: I.checkout },
    { type: 'Blocks', from: I.terms, to: I.checkout },
    { type: 'Blocks', from: I.packaging, to: I.dryRun },
    { type: 'Blocks', from: I.messaging, to: I.faq },
    { type: 'Blocks', from: I.terms, to: I.faq },
    { type: 'Blocks', from: I.emails, to: I.goNoGo },
    { type: 'Blocks', from: I.press, to: I.goNoGo },
    { type: 'Blocks', from: I.checkout, to: I.goNoGo },
  ];

  const c = (persona: NodeId, weight: number, daysAgo: number): DemoContribution => ({
    persona,
    weight,
    lastActivity: d(-daysAgo),
  });

  const pages: DemoPage[] = [
    {
      demoKey: D.launchPlan,
      spaceKey: 'QPL',
      title: 'Q1 Launch Plan: Quillpond Pro',
      docType: 'plan',
      owner: P.priya,
      team: T.marketing,
      priority: 'critical',
      documents: [E.campaign],
      contributors: [c(P.priya, 17, 2), c(P.dana, 3, 9)],
      lastModified: d(-2),
      lastOwnerReview: d(-2),
      labels,
      outline: ['Launch goals', 'Timeline and milestones', 'Channel plan', 'Owners by workstream', 'Risks'],
    },
    {
      demoKey: D.messaging,
      spaceKey: 'QPL',
      title: 'Messaging & Positioning Brief',
      docType: 'spec',
      owner: P.priya,
      team: T.marketing,
      priority: 'high',
      documents: [I.messaging],
      contributors: [c(P.priya, 12, 1)],
      lastModified: d(-1),
      lastOwnerReview: d(-1),
      labels,
      outline: ['Positioning statement', 'Audience', 'Proof points', 'Tagline options', 'Claims to clear with Legal'],
    },
    {
      demoKey: D.pricing,
      spaceKey: 'QPL',
      title: 'Pricing Decision Record',
      docType: 'decision',
      owner: P.yuki,
      team: T.product,
      priority: 'critical',
      documents: [E.pricing],
      contributors: [c(P.rafael, 6, 3), c(P.yuki, 4, 12), c(P.helena, 2, 14)],
      // Changed three days ago, after the epic started; the owner last reviewed it twelve days ago.
      lastModified: d(-3),
      lastOwnerReview: d(-12),
      labels,
      outline: ['Decision', 'Price points considered', 'Willingness-to-pay analysis', 'Open questions'],
    },
    {
      demoKey: D.legal,
      spaceKey: 'QPL',
      title: 'Legal & Compliance Review Checklist',
      docType: 'review',
      owner: P.helena,
      team: T.legal,
      priority: 'critical',
      documents: [E.legal],
      contributors: [c(P.helena, 14, 2)],
      lastModified: d(-2),
      lastOwnerReview: d(-2),
      labels,
      outline: ['Subscription terms', 'Marketing claims', 'Data processing', 'Sign-off log'],
    },
    {
      demoKey: D.brand,
      spaceKey: 'QPL',
      title: 'Brand Guidelines v3',
      docType: 'guideline',
      owner: P.lena,
      team: T.marketing,
      priority: 'medium',
      documents: [E.brand],
      contributors: [c(P.lena, 5, 4), c(P.mateo, 5, 6), c(P.ingrid, 3, 8)],
      lastModified: d(-11),
      lastOwnerReview: d(-11),
      labels,
      outline: ['Logo and colour', 'Typography', 'Imagery', 'Voice and tone'],
    },
    {
      demoKey: D.runbook,
      spaceKey: 'QPL',
      title: 'Ops Launch Runbook',
      docType: 'runbook',
      owner: P.tomas,
      team: T.ops,
      priority: 'high',
      documents: [E.ops],
      contributors: [c(P.tomas, 6, 5), c(P.aisha, 9, 3)],
      lastModified: d(-5),
      lastOwnerReview: d(-4),
      labels,
      outline: ['Order to fulfilment flow', 'Billing checks', 'Support escalation', 'Launch-day rota'],
    },
    {
      demoKey: D.web,
      spaceKey: 'QPL',
      title: 'Launch Website Spec',
      docType: 'spec',
      owner: P.ingrid,
      team: T.product,
      priority: 'high',
      documents: [E.web],
      contributors: [c(P.ingrid, 5, 2), c(P.yuki, 5, 7), c(P.mateo, 3, 6)],
      lastModified: d(-7),
      lastOwnerReview: d(-7),
      labels,
      outline: ['Page map', 'Landing page', 'Pricing page', 'Checkout flow', 'Tracking'],
    },
  ];

  const a = (persona: NodeId, target: NodeId, weight: number, daysAgo: number): DemoActivity => ({
    persona,
    target,
    weight,
    lastActivity: d(-daysAgo),
  });

  const activity: DemoActivity[] = [
    a(P.dana, E.campaign, 4, 3),
    a(P.mateo, E.campaign, 3, 5),
    a(P.rafael, E.pricing, 3, 2),
    a(P.kofi, E.legal, 2, 6),
    a(P.rafael, I.terms, 1, 10),
    a(P.mateo, E.brand, 3, 7),
    a(P.ingrid, E.brand, 3, 9),
    a(P.yuki, E.web, 4, 4),
    a(P.mateo, E.web, 3, 8),
    a(P.lena, I.landing, 2, 6),
    a(P.aisha, E.ops, 3, 4),
    a(P.yuki, E.ops, 2, 6),
    a(P.rafael, I.dryRun, 2, 9),
  ];

  return {
    label: DEMO_LABEL,
    company: DEMO_COMPANY,
    name: 'Q1 Product & Marketing Launch',
    referenceDate,
    space: { key: 'QPL', name: 'Quillpond Pro Launch' },
    personas,
    teams,
    projects,
    goals,
    epics,
    issues,
    links,
    pages,
    activity,
  };
}

/** Turn a seeding blueprint into the graph the engine works on. */
export function graphFromBlueprint(blueprint: DemoSeedBlueprint): OrgGraph {
  const source = 'demo' as const;
  const nodes: GraphNode[] = [];
  const edges: GraphEdge[] = [];
  const edge = (type: EdgeType, from: NodeId, to: NodeId, extra?: Partial<GraphEdge>): void => {
    edges.push({ id: makeEdgeId(type, from, to), type, from, to, source, ...extra });
  };

  for (const team of blueprint.teams) nodes.push({ id: team.demoKey, kind: 'team', label: team.name, source });
  for (const persona of blueprint.personas) {
    nodes.push({
      id: persona.demoKey,
      kind: 'person',
      label: persona.name,
      role: persona.role,
      capacityDaysPerWeek: persona.capacityDaysPerWeek,
      baseLoadDaysPerWeek: persona.baseLoadDaysPerWeek,
      active: true,
      source,
    });
    edge('member_of', persona.demoKey, persona.team);
  }
  for (const goal of blueprint.goals) {
    nodes.push({
      id: goal.demoKey,
      kind: 'goal',
      label: goal.name,
      key: goal.key,
      targetDate: goal.targetDate,
      priority: goal.priority,
      status: 'in_progress',
      source,
    });
    edge('owned_by', goal.demoKey, goal.owner);
  }
  for (const epic of blueprint.epics) {
    nodes.push({
      id: epic.demoKey,
      kind: 'epic',
      label: epic.summary,
      key: epic.key,
      status: epic.status,
      startDate: epic.startDate,
      dueDate: epic.dueDate,
      priority: epic.priority,
      projectKey: epic.projectKey,
      source,
    });
    edge('owned_by', epic.demoKey, epic.owner);
    edge('owned_by_team', epic.demoKey, epic.team);
    for (const goal of epic.goals) edge('supports', epic.demoKey, goal);
  }
  for (const issue of blueprint.issues) {
    nodes.push({
      id: issue.demoKey,
      kind: 'issue',
      label: issue.summary,
      key: issue.key,
      status: issue.status,
      dueDate: issue.dueDate,
      remainingEffortDays: issue.remainingEffortDays,
      priority: issue.priority,
      projectKey: issue.projectKey,
      component: issue.component,
      source,
    });
    edge('child_of', issue.demoKey, issue.epic);
    edge('assigned_to', issue.demoKey, issue.assignee);
  }
  for (const link of blueprint.links) edge('blocks', link.from, link.to);
  for (const page of blueprint.pages) {
    nodes.push({
      id: page.demoKey,
      kind: 'doc',
      label: page.title,
      docType: page.docType,
      lastModified: page.lastModified,
      lastOwnerReview: page.lastOwnerReview,
      priority: page.priority,
      spaceKey: page.spaceKey,
      source,
    });
    edge('owned_by', page.demoKey, page.owner);
    edge('owned_by_team', page.demoKey, page.team);
    for (const target of page.documents) edge('documents', page.demoKey, target);
    for (const contribution of page.contributors) {
      edge('contributed_to', contribution.persona, page.demoKey, {
        weight: contribution.weight,
        lastActivity: contribution.lastActivity,
      });
    }
  }
  for (const item of blueprint.activity) {
    edge('contributed_to', item.persona, item.target, { weight: item.weight, lastActivity: item.lastActivity });
  }
  return {
    schemaVersion: 1,
    referenceDate: blueprint.referenceDate,
    name: `${blueprint.company}: ${blueprint.name}`,
    nodes,
    edges,
  };
}

/** The demo org graph for a given "today". */
export function buildDemoOrg(referenceDate: IsoDate): OrgGraph {
  return graphFromBlueprint(demoSeedBlueprint(referenceDate));
}

/** The three scenarios the demo walks through. */
export const DEMO_PRESETS: readonly DemoPreset[] = [
  {
    id: 'lose-launch-lead',
    name: 'Lose the launch lead',
    description: 'Priya Raman, who runs the launch campaign and wrote its plan, leaves the company.',
    shocks: [{ type: 'remove_person', personId: P.priya }],
  },
  {
    id: 'legal-review-slips',
    name: 'Legal review slips 2 weeks',
    description: 'The Legal & Compliance Review epic finishes ten business days later than planned.',
    shocks: [{ type: 'slip', nodeId: E.legal, businessDays: 10 }],
  },
  {
    id: 'marketing-capacity-cut',
    name: 'Marketing capacity cut 50%',
    description: 'Half of the Marketing team\'s time is pulled onto other work.',
    shocks: [{ type: 'cut_capacity', teamId: T.marketing, percent: 50 }],
  },
];
