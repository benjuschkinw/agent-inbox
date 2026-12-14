import type { Lang } from "./i18n";
import type { Inbox, Item, Job } from "./store";

/**
 * Sample data for the static demo (src/demo.ts). Nothing here is real: the agents are the three
 * clients the README names, everything they ask about is invented, and no person, customer or
 * company is named. This module is never imported by src/index.ts, so no deployment can serve it
 * (scripts/build-demo.test.mjs checks the import graph).
 *
 * Every timestamp is relative to the build instant, so a page built today never reads as stale.
 */

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

export interface DemoData {
  inbox: Inbox;
  jobs: Job[];
  connections: { id: string; label: string; static?: boolean }[];
  /** connectionId -> last check_answers. */
  pickups: Map<string, number>;
  /** connectionId -> answers it has not read yet. */
  unread: Map<string, number>;
  historyPickups: Map<string, number>;
}

/** Fixed ids, so two builds of the same data produce the same page (stable screenshots, clean diffs). */
const CONNECTION = {
  claude: "oauth-1f4b2d7a-3c21-4e88-9a60-5b7d0c1e2f34",
  codex: "oauth-2a9c6e51-7d04-4b19-8f3a-6c2e1d0b4a57",
  chatgpt: "oauth-3e7d8c04-5b16-4a2f-9c81-7d4e3f2a1b60",
} as const;

const ITEM = {
  migration: "a1c3e5f7-1b2d-4f60-8a91-0c2e4d6f8a11",
  tone: "b2d4f608-2c3e-4071-9ba2-1d3f5e7a9b22",
  release: "c3e5071a-3d4f-4182-8cb3-2e4a6f8b0c33",
  prefix: "d4f6182b-4e50-4293-9dc4-3f5b708c1d44",
  accent: "e5072a3c-5f61-43a4-8ed5-406c819d2e55",
  vat: "f6183b4d-6072-44b5-9fe6-517d920e3f66",
  databases: "07294c5e-7183-45c6-80f7-628e031f4077",
  cache: "183a5d6f-8294-46d7-91a8-739f14205188",
  webhook: "294b6e70-93a5-47e8-82b9-840a25316299",
} as const;

/** Base of an item: every field explicit, so a new column in `Item` shows up as a type error here. */
function item(fields: Partial<Item> & Pick<Item, "id" | "connectionId" | "label" | "question" | "context" | "createdAt">): Item {
  return {
    options: null,
    recommendation: null,
    status: "open",
    answer: null,
    result: null,
    answeredAt: null,
    doneAt: null,
    withdrawnAt: null,
    snoozedAt: null,
    urgent: false,
    tag: null,
    why: null,
    recommendationReason: null,
    deadlineAt: null,
    ifNoAnswer: null,
    ...fields,
  };
}

function job(fields: Partial<Job> & Pick<Job, "connectionId" | "label" | "job" | "title" | "state" | "lastReportAt">): Job {
  return {
    schedule: null,
    note: null,
    nextRunAt: null,
    createdAt: fields.lastReportAt - 2 * DAY,
    action: null,
    url: null,
    ...fields,
  };
}

/**
 * The demo data for one language. The agent-written texts are translated too: an agent writes in the
 * language of the person it asks, so a German demo with English questions would misrepresent the product.
 */
export function demoData(lang: Lang, now: number): DemoData {
  /** English text, German text. */
  const t = (en: string, de: string): string => (lang === "de" ? de : en);

  const migration = item({
    id: ITEM.migration,
    connectionId: CONNECTION.claude,
    label: "claude-code",
    urgent: true,
    tag: "deploy",
    createdAt: now - 11 * MINUTE,
    question: t("Run migration 0014 on production now? It rewrites 4,200 invoice rows.", "Migration 0014 jetzt auf Produktion laufen lassen? Sie schreibt 4.200 Rechnungszeilen um."),
    context: t(
      "The invoice-sync rewrite is green on staging and the branch is merged.\n- The backup from 02:00 restores in about six minutes\n- The rewrite locks the `invoices` table for roughly 40 seconds\n- Three billing runs are active right now",
      "Der Umbau von invoice-sync ist auf Staging grün, der Branch ist gemergt.\n- Das Backup von 02:00 Uhr spielt in etwa sechs Minuten zurück\n- Der Umbau sperrt die Tabelle `invoices` für rund 40 Sekunden\n- Gerade laufen drei Abrechnungsläufe",
    ),
    why: t(
      "A lock during a billing run can leave an invoice with a stale total, and I would have to repair those rows by hand.\nWaiting costs nothing except a day.",
      "Eine Sperre mitten im Abrechnungslauf kann eine Rechnung mit veraltetem Betrag hinterlassen, und die müsste ich dann von Hand reparieren.\nWarten kostet nur einen Tag.",
    ),
    options: [
      t("Run it now", "Jetzt laufen lassen"),
      t("Run it tonight at 02:00", "Heute Nacht um 02:00 laufen lassen"),
      t("Hold off, I will rework the migration", "Erst mal nicht, ich baue die Migration um"),
    ],
    recommendation: t("Run it tonight at 02:00", "Heute Nacht um 02:00 laufen lassen"),
    recommendationReason: t(
      "The last billing run finishes at 23:40, so a 40-second lock at 02:00 reaches nobody.",
      "Der letzte Abrechnungslauf endet um 23:40 Uhr, eine 40-Sekunden-Sperre um 02:00 Uhr trifft also niemanden.",
    ),
  });

  const tone = item({
    id: ITEM.tone,
    connectionId: CONNECTION.chatgpt,
    label: "chatgpt",
    createdAt: now - 4 * HOUR,
    question: t("How firm may the launch date sound on the landing page?", "Wie verbindlich darf das Startdatum auf der Landingpage klingen?"),
    context: t(
      "The landing page draft needs one line about availability. Three wordings are in play:\n- \"from March\"\n- \"spring\"\n- a concrete date\nThe build plan currently ends mid-March, with two weeks of slack.",
      "Für die Landingpage fehlt eine Zeile zur Verfügbarkeit. Drei Formulierungen stehen zur Wahl:\n- „ab März“\n- „Frühjahr“\n- ein konkretes Datum\nDer Bauplan endet derzeit Mitte März, mit zwei Wochen Luft.",
    ),
    why: t(
      "I cannot judge how binding a date reads outside, and a date on a public page is hard to take back.",
      "Ich kann nicht einschätzen, wie verbindlich ein Datum nach außen wirkt, und ein Datum auf einer öffentlichen Seite nimmt man schwer zurück.",
    ),
  });

  const release = item({
    id: ITEM.release,
    connectionId: CONNECTION.codex,
    label: "codex",
    tag: "release",
    createdAt: now - 2 * HOUR,
    deadlineAt: now + 5 * HOUR,
    ifNoAnswer: t("I ship today and list the Safari issue as known.", "Ich veröffentliche heute und führe den Safari-Fehler als bekanntes Problem."),
    question: t("Ship 2.4.0 today, or wait for the Safari fix?", "2.4.0 heute veröffentlichen oder auf den Safari-Fix warten?"),
    context: t(
      "2.4.0 is tagged, the release notes are drafted, CI is green.\n- 11 fixes, one known issue: on Safari 17 the sticky send bar jumps while scrolling\n- The fix exists on a branch but needs a review, so it would be tomorrow",
      "2.4.0 ist getaggt, die Release Notes sind entworfen, die CI ist grün.\n- 11 Fehlerbehebungen, ein bekanntes Problem: auf Safari 17 springt die angedockte Sendeleiste beim Scrollen\n- Der Fix liegt auf einem Branch, braucht aber ein Review, wird also morgen",
    ),
    options: [t("Ship today, note the Safari issue", "Heute veröffentlichen, Safari-Fehler vermerken"), t("Wait for the Safari fix", "Auf den Safari-Fix warten")],
  });

  const prefix = item({
    id: ITEM.prefix,
    connectionId: CONNECTION.claude,
    label: "claude-code",
    tag: "cleanup",
    createdAt: now - 26 * HOUR,
    snoozedAt: now - 3 * HOUR,
    question: t("Rename the `pf_` table prefix before the public release?", "Das Tabellen-Präfix `pf_` vor der Veröffentlichung umbenennen?"),
    context: t(
      "Five tables still carry the prefix of the first prototype. Renaming them is one migration plus 23 call sites; nothing about it is urgent.",
      "Fünf Tabellen tragen noch das Präfix des ersten Prototyps. Umbenennen heißt eine Migration und 23 Fundstellen im Code; dringend ist daran nichts.",
    ),
  });

  const accent = item({
    id: ITEM.accent,
    connectionId: CONNECTION.codex,
    label: "codex",
    createdAt: now - 3 * HOUR,
    status: "answered",
    answeredAt: now - 12 * MINUTE,
    question: t("Use the orange accent for the primary button?", "Den orangen Akzent für den Hauptknopf nehmen?"),
    answer: t("Yes — orange, but only for the primary button.", "Ja — orange, aber nur für den Hauptknopf."),
    context: t("The accent is currently used for the recording badge only.", "Der Akzent wird bisher nur für die Aufnahme-Markierung verwendet."),
  });

  const checkout = item({
    id: "600b626e-50fc-49ab-a075-bbd37cd10565",
    connectionId: CONNECTION.codex,
    label: "codex",
    createdAt: now - 2 * HOUR,
    status: "answered",
    delivery: "received",
    answeredAt: now - 30 * MINUTE,
    question: t("Which test should I fix first in PR #214?", "Welchen Test soll ich in PR #214 zuerst reparieren?"),
    answer: t("Fix the checkout test", "Zuerst den Checkout-Test"),
    context: t("Two tests fail intermittently.", "Zwei Tests schlagen gelegentlich fehl."),
  });

  const vat = item({
    id: ITEM.vat,
    connectionId: CONNECTION.chatgpt,
    label: "chatgpt",
    createdAt: now - 7 * HOUR,
    status: "answered",
    answeredAt: now - 5 * HOUR,
    question: t("Should the invoice PDF show the VAT ID?", "Soll die Umsatzsteuer-ID auf das Rechnungs-PDF?"),
    answer: t("Yes, under the address.", "Ja, unter die Adresse."),
    context: t("The template has room under the address block.", "Die Vorlage hat unter dem Adressblock Platz."),
  });

  const databases = item({
    id: ITEM.databases,
    connectionId: CONNECTION.claude,
    label: "claude-code",
    createdAt: now - 2 * DAY,
    status: "done",
    answeredAt: now - 25 * HOUR,
    doneAt: now - 23 * HOUR,
    question: t("Delete the two unused databases?", "Die zwei unbenutzten Datenbanken löschen?"),
    answer: t("Delete `inbox-old`, keep `inbox-stage`.", "`inbox-old` löschen, `inbox-stage` behalten."),
    result: t(
      "Deleted `inbox-old` (3 tables, no read in 30 days); `inbox-stage` untouched.\nTwo of the five free databases are in use now.",
      "`inbox-old` gelöscht (3 Tabellen, seit 30 Tagen kein Lesezugriff); `inbox-stage` unverändert.\nJetzt sind zwei der fünf kostenlosen Datenbanken belegt.",
    ),
    context: t("Neither database has been read for 30 days.", "Auf beide Datenbanken gab es seit 30 Tagen keinen Lesezugriff."),
  });

  const cache = item({
    id: ITEM.cache,
    connectionId: CONNECTION.codex,
    label: "codex",
    createdAt: now - 30 * HOUR,
    deadlineAt: now - 7 * HOUR,
    ifNoAnswer: t("I keep the cache at one hour and open an issue for it.", "Ich lasse den Cache bei einer Stunde und lege dafür ein Issue an."),
    question: t("Raise the cache to 24 hours before the campaign?", "Den Cache vor der Kampagne auf 24 Stunden hochsetzen?"),
    context: t("The campaign starts tomorrow and the pricing page is the only page with a short cache.", "Die Kampagne startet morgen, und die Preisseite ist die einzige Seite mit kurzem Cache."),
  });

  const webhook = item({
    id: ITEM.webhook,
    connectionId: CONNECTION.chatgpt,
    label: "chatgpt",
    createdAt: now - 2 * DAY - 3 * HOUR,
    status: "withdrawn",
    withdrawnAt: now - 2 * DAY,
    question: t("Retry the webhook that failed at 03:12?", "Den um 03:12 Uhr fehlgeschlagenen Webhook erneut senden?"),
    context: t("The provider answered with 503 twice.", "Der Anbieter hat zweimal mit 503 geantwortet."),
  });

  const inbox: Inbox = {
    // Same order as store.listInbox: urgent first, then oldest first.
    active: [migration, tone, release],
    activeTotal: 3,
    urgentTotal: 1,
    snoozed: [prefix],
    snoozedTotal: 1,
    // Same order as the SQL breakdown: count first, then label.
    perAgent: [
      { connectionId: CONNECTION.chatgpt, label: "chatgpt", count: 1 },
      { connectionId: CONNECTION.claude, label: "claude-code", count: 1 },
      { connectionId: CONNECTION.codex, label: "codex", count: 1 },
    ],
    // Newest first by the time the row shows (done, withdrawn, answered, deadline, created).
    history: [accent, checkout, vat, cache, databases, webhook],
  };

  const jobs: Job[] = [
    job({
      connectionId: CONNECTION.codex,
      label: "codex",
      job: "backport-lts",
      title: t("Backport 2.3.4 to the LTS branch", "2.3.4 auf den LTS-Branch zurückportieren"),
      state: "waiting",
      lastReportAt: now - 18 * MINUTE,
      action: t("Approve the pull request so I can continue.", "Den Pull Request freigeben, damit ich weitermachen kann."),
      // A harmless https link: the demo is a web page, so it never offers to open a local app.
      url: "https://github.com/benjuschkinw/agent-inbox/actions",
      note: t("Seven of nine commits are cherry-picked; the last two touch the migration.", "Sieben von neun Commits sind übernommen; die letzten zwei berühren die Migration."),
    }),
    job({
      connectionId: CONNECTION.claude,
      label: "claude-code",
      job: "dep-audit",
      title: t("Nightly dependency audit", "Nächtliche Abhängigkeitsprüfung"),
      state: "failed",
      schedule: t("daily 03:00", "täglich 03:00"),
      lastReportAt: now - 70 * MINUTE,
      note: t("Two high findings in one transitive dependency; no fixed version yet.", "Zwei hohe Befunde in einer transitiven Abhängigkeit; noch keine behobene Version."),
    }),
    job({
      connectionId: CONNECTION.chatgpt,
      label: "chatgpt",
      job: "status-watch",
      title: t("Watch the payment provider's status page", "Statusseite des Zahlungsanbieters beobachten"),
      state: "running",
      schedule: t("every hour", "jede Stunde"),
      lastReportAt: now - 8 * MINUTE,
      nextRunAt: now + 42 * MINUTE,
    }),
    job({
      connectionId: CONNECTION.codex,
      label: "codex",
      job: "docs-index",
      title: t("Rebuild the docs search index", "Suchindex der Dokumentation neu bauen"),
      state: "ok",
      schedule: t("daily 06:00", "täglich 06:00"),
      lastReportAt: now - 3 * HOUR,
      nextRunAt: now + 6 * HOUR,
      note: t("412 pages indexed in 31 s.", "412 Seiten in 31 s indexiert."),
    }),
    job({
      connectionId: CONNECTION.claude,
      label: "claude-code",
      job: "screenshot-migration",
      title: t("Migrate the old screenshots", "Alte Bildschirmfotos übernehmen"),
      state: "paused",
      lastReportAt: now - 3 * DAY,
      note: t("Paused until the new frames are drawn.", "Pausiert, bis die neuen Rahmen gezeichnet sind."),
    }),
  ];

  return {
    inbox,
    jobs,
    connections: [
      { id: CONNECTION.chatgpt, label: "chatgpt" },
      { id: CONNECTION.claude, label: "claude-code" },
      { id: CONNECTION.codex, label: "codex" },
    ],
    pickups: new Map([
      [CONNECTION.claude, now - 9 * MINUTE],
      // Before the answer above, so codex still has one answer waiting for it.
      [CONNECTION.codex, now - 40 * MINUTE],
      [CONNECTION.chatgpt, now - 4 * HOUR],
    ]),
    unread: new Map([[CONNECTION.codex, 1]]),
    historyPickups: new Map([
      [CONNECTION.claude, now - 9 * MINUTE],
      [CONNECTION.codex, now - 40 * MINUTE],
      [CONNECTION.chatgpt, now - 4 * HOUR],
    ]),
  };
}
