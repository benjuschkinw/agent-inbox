import type { Env } from "./env";

/**
 * Human-facing UI language: one per deployment, chosen by the Worker var `UI_LANG` ("en" default, "de").
 * Anything else (unset, empty, unknown) means English. No per-request negotiation, no library.
 * Only text a HUMAN reads goes through here; everything an agent receives (MCP results, errors,
 * instructions) is English and lives next to the tool code.
 *
 * Naming: a key ending in `Html` is trusted markup (or takes arguments that the caller already escaped);
 * every other string is plain text and is escaped by the caller before it reaches a page.
 */
export type Lang = "en" | "de";

export function langOf(env: { UI_LANG?: string } | Env): Lang {
  const value = typeof env.UI_LANG === "string" ? env.UI_LANG.trim().toLowerCase() : "";
  return value === "de" ? "de" : "en";
}

/** Strings the served client scripts (push.js, voice.js, service worker) show. */
export interface ScriptMessages {
  /** Fallback notification title when the payload is unreadable. */
  newQuestion: string;
  pushUnsupported: string;
  /** Asked before sending when a started answer in the other tab cannot be kept. */
  draftLostConfirm: string;
  serverRejected: string;
  pushDisable: string;
  pushEnable: string;
  pushOn: string;
  pushBlocked: string;
  pushNotAllowedYet: string;
  errorPrefix: string;
  unknown: string;
  speak: string;
  stopRecording: string;
  timeout: string;
  micDenied: string;
  noMic: string;
  recordingUnsupported: string;
  converting: string;
  nothingRecorded: string;
  noSpeech: string;
  inserted: string;
  recording: string;
  recordingFailed: string;
}

export interface Messages {
  /** Product name: page title, headline, home-screen title. */
  appName: string;
  appNameLong: string;
  /** Local time of a timestamp (already formatted by the language's formatter). */
  time(formatted: string): string;
  timeFormat: { locale: string; timeZone: string };
  /** Short weekday name as the language writes it; some ICU builds drop the German trailing dot. */
  weekday(short: string): string;

  // generic
  errorTitle: string;
  backToInbox: string;
  notFound: string;
  methodNotAllowed: string;
  invalidRequest: string;
  csrfReload: string;
  csrfReconnect: string;
  accessNotConfigured: string;
  accessForbidden: string;
  accessRequired: string;
  invalidEntry: string;

  // status
  statusOpen: string;
  statusAnswered: string;
  statusDone: string;
  statusWithdrawn: string;
  /** Not a status in the database: an open question whose deadline has passed (store.isExpired). */
  statusExpired: string;
  jobRunning: string;
  jobOk: string;
  jobFailed: string;
  jobWaiting: string;
  jobPaused: string;

  // relative times
  agoNow: string;
  agoMinutes(n: number): string;
  agoHours(n: number): string;
  agoDays(n: number): string;

  // relative times in the future (the compact row of a job that runs without the human)
  inNow: string;
  inMinutes(n: number): string;
  inHours(n: number): string;
  inDays(n: number): string;

  // question card
  chooseAnswer: string;
  recommended: string;
  clearChoice: string;
  urgent: string;
  whyIAsk: string;
  suggestHeading: string;
  whyRecommended: string;
  speak: string;
  bringBack: string;
  later: string;
  /** Appended after the agent label: "<label> fragt". */
  asksSuffix: string;
  whatHappened: string;
  ownAnswerWithOption: string;
  yourAnswer: string;
  agentResult: string;
  /** Chip on a question with a deadline; the argument is the formatted deadline. */
  dueAt(formatted: string): string;
  /** What the agent does without an answer by the deadline (plain text, escaped by the caller). */
  withoutAnswer(text: string): string;

  // history (expired questions and the lifecycle line)
  /** Word before the timestamp of an expired question, instead of a bare time. */
  historyDue: string;
  notAnswerableAnyMore: string;
  /** First line of the agent's result. */
  lifeDone(head: string): string;
  /** Trusted markup: `ago` is already escaped; `late` adds the "the agent may not come back" hint. */
  lifeWaitingHtml(ago: string, late: boolean): string;
  delivery: Record<import("./store").Delivery, string>;
  lifePickedHtml(ago: string): string;
  singlePickup: string;

  // jobs
  jobOverdue: string;
  jobSilentForHours(n: number): string;
  jobSilentForDays(n: number): string;
  jobReported: string;
  jobNextRun: string;
  /** Trusted markup: shown when no job is reported at all. */
  jobsEmptyHtml: string;
  noJobNeedsYou: string;
  groupNeedsYou(n: number): string;
  groupWithoutYou(n: number): string;
  groupResting(n: number): string;
  /** What to do when the agent named no action itself. */
  jobActionFailed: string;
  jobActionOverdue: string;
  jobDetails: string;
  jobRemove: string;
  openInCodex: string;
  /** Shown under a codex:// link on touch devices only: ChatGPT on iPhone reaches the thread through Codex remote access (reported), else maybe not. */
  openInCodexPhoneNote: string;
  openInClaude: string;
  openLink: string;

  // dashboard + tabs
  kpiOpen: string;
  kpiUrgent: string;
  kpiLater: string;
  zeroOpen: string;
  /** Agent rows: when the agent last looked for answers, and how many answers it has not read yet. */
  neverChecked: string;
  lastChecked(ago: string): string;
  unreadAnswers(n: number): string;
  neverCheckedAfterUnread: string;
  lastCheckedAfterUnread(ago: string): string;
  pickupHint: string;
  tabOpen: string;
  tabLater: string;
  tabRunning: string;
  tabHistory: string;
  tabsLabel: string;
  kbHintHtml: string;
  emptyLater: string;
  emptyHistory: string;
  moreAfterSend(n: number): string;
  sendAnswers: string;
  takeSuggestions: string;
  pushEnable: string;
  pushNotConfigured: string;
  signedInAs: string;
  refresh: string;
  connections: string;
  /**
   * Only the static GitHub Pages demo renders these two (src/demo.ts); no deployment does.
   * Trusted markup: the banner emphasises the word "Demo".
   */
  demoBannerHtml: string;
  demoDeployOwn: string;
  /** Shown only without JavaScript, where the demo cannot answer anything (it has no server). */
  demoNeedsScript: string;

  // bulk submit
  flashAnswered(n: number): string;
  flashSnoozed(n: number): string;
  flashRestored(n: number): string;
  flashDuplicate(n: number): string;
  flashWithdrawn(n: number): string;
  flashJobRemoved: string;
  flashExpired(n: number): string;
  tooMuchAtOnce: string;
  nothingEntered: string;
  tooManyItems(max: number): string;
  questionNotFound: string;
  answerTooLong(question: string, max: number): string;
  answerBadChars(question: string): string;
  invalidChoice(question: string): string;

  // connections
  connectionsTitle: string;
  sparkAria: string;
  questionsIn7Days(n: number): string;
  oauthConnectedHtml(created: string, last: string): string;
  staticTokenHtml(last: string): string;
  disconnectConfirm(label: string): string;
  disconnectButton: string;
  bridgeRemoval: string;
  staticRemoval: string;
  disconnectedFlash: string;
  disconnectedWithdrawn(n: number): string;
  noConnections: string;
  invalidConnection: string;
  confirmDisconnect: string;
  connectionNotFound: string;
  disconnectIncomplete: string;

  // consent
  consentPageTitle: string;
  consentHeading: string;
  consentWantsHtml(name: string): string;
  publishedByHtml(domain: string): string;
  unverifiedApp: string;
  redirectGoesToHtml(host: string): string;
  loopbackWarnHtml: string;
  legendConnection: string;
  modeNew: string;
  labelField: string;
  labelHint: string;
  modeAttachHtml: string;
  attachWarn: string;
  approve: string;
  deny: string;
  authInvalid: string;
  clientMetadata: string;
  attachMissing: string;
  labelInvalid: string;
  labelTaken(label: string): string;
  labelTakenRace(label: string): string;
  chooseMode: string;

  // push notification (sent to the device, rendered by the service worker)
  pushUrgentPrefix: string;
  pushAsks(label: string): string;
  pushBody: string;
  /** Daily reminder about questions still waiting; `since` is the day the oldest one arrived. */
  reminderOneTitle: string;
  reminderManyTitle(n: number): string;
  reminderOneBody(since: string): string;
  reminderManyBody(since: string): string;

  // JSON errors of the PWA routes (shown by push.js / voice.js)
  pushNotAvailable: string;
  pushServiceUnsupported: string;
  subscriptionKeysInvalid: string;
  deviceLimit(max: number): string;
  voiceNotConfigured: string;
  audioOnly: string;
  recordingTooLong: string;
  nothingRecordedServer: string;
  voiceDailyLimit: string;
  transcribeTimeout: string;
  transcribeFailed: string;

  js: ScriptMessages;
}

const dePlural = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;

const de = {
  appName: "Postfach",
  appNameLong: "Agent-Postfach",
  time: (formatted) => `${formatted} Uhr`,
  timeFormat: { locale: "de-DE", timeZone: "Europe/Berlin" },
  weekday: (short) => (short.endsWith(".") ? short : `${short}.`),

  errorTitle: "Fehler",
  backToInbox: "Zurück zum Postfach",
  notFound: "Nicht gefunden.",
  methodNotAllowed: "Methode nicht erlaubt.",
  invalidRequest: "Ungültige Anfrage.",
  csrfReload: "Die Anfrage wurde aus Sicherheitsgründen abgelehnt. Bitte Seite neu laden.",
  csrfReconnect: "Die Anfrage wurde aus Sicherheitsgründen abgelehnt. Bitte im Client erneut verbinden.",
  accessNotConfigured: "Der Zugang ist nicht konfiguriert.",
  accessForbidden: "Dieses Konto ist nicht berechtigt.",
  accessRequired: "Anmeldung über Cloudflare Access erforderlich.",
  invalidEntry: "Ungültiger Eintrag.",

  statusOpen: "Offen",
  statusAnswered: "Beantwortet",
  statusDone: "Erledigt",
  statusWithdrawn: "Zurückgezogen",
  statusExpired: "Verfallen",
  jobRunning: "läuft",
  jobOk: "erfolgreich",
  jobFailed: "Fehler",
  jobWaiting: "wartet",
  jobPaused: "pausiert",

  agoNow: "vor wenigen Sekunden",
  agoMinutes: (n) => `vor ${n} Min.`,
  agoHours: (n) => `vor ${n} Std.`,
  agoDays: (n) => `vor ${n} Tagen`,

  inNow: "jetzt",
  inMinutes: (n) => `in ${n} Min.`,
  inHours: (n) => `in ${n} Std.`,
  inDays: (n) => `in ${n} Tagen`,

  chooseAnswer: "Antwort wählen",
  recommended: "Empfohlen",
  clearChoice: "Auswahl aufheben",
  urgent: "Dringend",
  whyIAsk: "Warum ich frage",
  suggestHeading: "So würde ich antworten",
  whyRecommended: "Warum empfohlen:",
  speak: "Sprechen",
  bringBack: "Zurückholen",
  later: "Später",
  asksSuffix: "fragt",
  whatHappened: "Was passiert ist",
  ownAnswerWithOption: "Eigene Antwort oder Ergänzung zur gewählten Option",
  yourAnswer: "Deine Antwort",
  agentResult: "Was der Agent daraus gemacht hat",
  dueAt: (formatted) => `Frist: ${formatted}`,
  withoutAnswer: (text) => `Ohne Antwort: ${text}`,

  historyDue: "Frist",
  notAnswerableAnyMore: "Nicht mehr beantwortbar.",
  lifeDone: (head) => `Erledigt: ${head}`,
  lifeWaitingHtml: (ago, late) =>
    `Antwort wartet auf Abholung &middot; beantwortet ${ago}${late ? " &middot; der Agent meldet sich vielleicht nicht mehr" : ""}`,
  delivery: {
    waiting: "Wartet auf den ursprünglichen Chat",
    waking: "Chat wird benachrichtigt · Abruf steht aus",
    failed: "Chat konnte nicht fortgesetzt werden · im ursprünglichen Chat nachsehen",
    received: "Vom ursprünglichen Chat abgerufen · Ergebnis steht aus",
  },
  singlePickup: "Antwort abgerufen · Ergebnis steht aus",
  lifePickedHtml: (ago) => `Abgeholt, Ergebnis steht aus &middot; Agent sah zuletzt ${ago} nach`,

  jobOverdue: "überfällig",
  jobSilentForHours: (n) => `seit ${n} Std. still`,
  jobSilentForDays: (n) => `seit ${n} Tagen still`,
  jobReported: "gemeldet",
  jobNextRun: "Nächster Lauf:",
  jobsEmptyHtml: "Gerade braucht dich kein Job. Es meldet auch kein Agent laufende Arbeit &ndash; Agenten tragen sich hier selbst ein.",
  noJobNeedsYou: "Gerade braucht dich kein Job.",
  groupNeedsYou: (n) => `Braucht dich (${n})`,
  groupWithoutYou: (n) => `Läuft ohne dich (${n})`,
  groupResting: (n) => `Ruht (${n})`,
  jobActionFailed: "Fehler – im Chat des Agenten nachsehen",
  jobActionOverdue: "Lauf ist überfällig – prüfen, ob der Agent noch läuft",
  jobDetails: "Details",
  jobRemove: "Entfernen",
  openInCodex: "In Codex öffnen",
  openInCodexPhoneNote: "Am iPhone führt das über die Codex-Fernsteuerung deines Computers in den Thread; ist der nicht erreichbar, bleibt es womöglich bei der Codex-Übersicht.",
  openInClaude: "In Claude öffnen",
  openLink: "Öffnen",

  kpiOpen: "Offen",
  kpiUrgent: "Dringend",
  kpiLater: "Später",
  zeroOpen: "Gerade wartet keine Frage auf dich.",
  neverChecked: "hat noch nie nach Antworten gesehen",
  lastChecked: (ago) => `sah zuletzt ${ago} nach Antworten`,
  unreadAnswers: (n) => `${dePlural(n, "Antwort", "Antworten")} noch nicht gelesen`,
  neverCheckedAfterUnread: "hat noch nie nachgesehen",
  lastCheckedAfterUnread: (ago) => `sah zuletzt ${ago} nach`,
  pickupHint: "Die Zeit zeigt, wann der Agent zuletzt nachgesehen hat. Wartende lokale Chats und unterstützte ChatGPT-Chats oder Dots mit aktivem Abo können automatisch weiterarbeiten. Andere Agenten lesen deine Antwort beim nächsten Abruf.",
  tabOpen: "Offen",
  tabLater: "Später",
  tabRunning: "Läuft",
  tabHistory: "Verlauf",
  tabsLabel: "Bereiche",
  kbHintHtml: "In einer Frage: <kbd>J</kbd> / <kbd>K</kbd> navigieren &middot; <kbd>1</kbd>&ndash;<kbd>9</kbd> wählen",
  emptyLater: "Nichts auf Später.",
  emptyHistory: "Noch nichts beantwortet.",
  moreAfterSend: (n) => `Weitere ${dePlural(n, "Frage", "Fragen")} nach dem Senden.`,
  sendAnswers: "Antworten senden",
  takeSuggestions: "Alle Vorschläge übernehmen",
  pushEnable: "Benachrichtigungen einschalten",
  pushNotConfigured: "Benachrichtigungen sind auf dem Server nicht eingerichtet.",
  signedInAs: "Angemeldet als",
  refresh: "Aktualisieren",
  connections: "Verbindungen",
  demoBannerHtml: "<strong>Demo</strong> — hier wird nichts gesendet. In deinem eigenen Postfach holt der Agent diese Antwort ab.",
  demoDeployOwn: "Eigenes Postfach einrichten",
  demoNeedsScript: "Diese Demo läuft ganz im Browser und braucht dafür JavaScript. Gesendet wird so oder so nichts.",

  flashAnswered: (n) => `${dePlural(n, "Antwort", "Antworten")} gesendet.`,
  flashSnoozed: (n) => `${dePlural(n, "Frage", "Fragen")} auf Später gelegt.`,
  flashRestored: (n) => `${dePlural(n, "Frage", "Fragen")} zurückgeholt.`,
  flashDuplicate: (n) => `${dePlural(n, "Frage war", "Fragen waren")} schon beantwortet.`,
  flashWithdrawn: (n) => `${dePlural(n, "Frage wurde", "Fragen wurden")} vom Agenten zurückgezogen.`,
  flashJobRemoved: "Eintrag entfernt. Meldet der Agent wieder, erscheint er erneut.",
  flashExpired: (n) => `Bei ${dePlural(n, "Frage", "Fragen")} war die Frist abgelaufen (im Verlauf).`,
  tooMuchAtOnce: "Das ist zu viel auf einmal. Bitte weniger Fragen gleichzeitig beantworten.",
  nothingEntered: "Bitte eine Option wählen, eine Antwort eintragen oder eine Frage auf Später legen.",
  tooManyItems: (max) => `Bitte höchstens ${max} Fragen auf einmal senden.`,
  questionNotFound: "Frage nicht gefunden.",
  answerTooLong: (question, max) => `Die Antwort ist zu lang (Frage: ${question}). Bitte höchstens ${max} Zeichen verwenden.`,
  answerBadChars: (question) => `Die Antwort enthält ungültige Steuerzeichen (Frage: ${question}).`,
  invalidChoice: (question) => `Ungültige Auswahl (Frage: ${question}).`,

  connectionsTitle: "Verbindungen",
  sparkAria: "Fragen pro Woche, letzte 8 Wochen",
  questionsIn7Days: (n) => `${dePlural(n, "Frage", "Fragen")} in 7 Tagen`,
  oauthConnectedHtml: (created, last) => `OAuth &middot; verbunden ${created} &middot; ${last}`,
  staticTokenHtml: (last) => `Statischer Token &middot; ${last}`,
  disconnectConfirm: (label) => `Ja, „${label}“ trennen: Zugang widerrufen, offene Fragen zurückziehen, Status-Meldungen löschen.`,
  disconnectButton: "Trennen",
  bridgeRemoval: "Zum Trennen das Worker-Secret BRIDGE_TOKEN_HASH löschen.",
  staticRemoval: "Wird nur über STATIC_TOKEN_HASHES entfernt (Eintrag löschen, Secret neu setzen).",
  disconnectedFlash: "Verbindung getrennt.",
  disconnectedWithdrawn: (n) => `${dePlural(n, "offene Frage wurde", "offene Fragen wurden")} zurückgezogen.`,
  noConnections: "Keine Verbindungen.",
  invalidConnection: "Ungültige Verbindung.",
  confirmDisconnect: "Bitte das Trennen ausdrücklich bestätigen.",
  connectionNotFound: "Verbindung nicht gefunden.",
  disconnectIncomplete: "Trennen unvollständig: Zugänge konnten nicht alle widerrufen werden. Bitte erneut versuchen.",

  consentPageTitle: "Verbindung zulassen",
  consentHeading: "Verbindung zulassen?",
  consentWantsHtml: (name) => `<strong>${name}</strong> möchte Fragen in deinem Postfach stellen und Antworten lesen.`,
  publishedByHtml: (domain) => `Veröffentlicht von <strong>${domain}</strong>.`,
  unverifiedApp: "Diese App hat sich selbst registriert; ihr Name ist nicht verifiziert.",
  redirectGoesToHtml: (host) => `Der Zugriff wird an <strong>${host}</strong> gesendet.`,
  loopbackWarnHtml:
    "<strong>Der Zugriff geht an eine App auf diesem Computer.</strong> Nur fortfahren, wenn du die Anmeldung gerade selbst dort gestartet hast.",
  legendConnection: "Verbindung",
  modeNew: "Neue, getrennte Verbindung anlegen",
  labelField: "Name der neuen Verbindung (Label)",
  labelHint: "Kleinbuchstaben, Ziffern, Punkt, Unterstrich, Bindestrich. Muss neu sein: Das Label darf keiner bestehenden Verbindung und keinem Token gehören.",
  modeAttachHtml: "Bestehende Verbindung übernehmen &ndash; sieht deren Fragen und Antworten",
  attachWarn:
    "Nur wählen, wenn dieser Client genau diese Verbindung fortsetzen soll. Der Name des Clients ist nicht verifiziert und beweist nicht, dass er zu dieser Verbindung gehört.",
  approve: "Zulassen",
  deny: "Ablehnen",
  authInvalid: "Die Autorisierungsanfrage ist ungültig, abgelaufen oder wurde bereits verwendet. Bitte im Client erneut verbinden.",
  clientMetadata: "Die Client-Metadaten konnten nicht abgerufen oder geprüft werden.",
  attachMissing: "Die gewählte Verbindung existiert nicht. Zurück gehen und neu wählen.",
  labelInvalid: "Ungültiges Label. Erlaubt: Kleinbuchstaben, Ziffern, Punkt, Unterstrich, Bindestrich (max. 40). Zurück gehen und korrigieren.",
  labelTaken: (label) =>
    `Das Label „${label}“ ist bereits vergeben (bestehende Verbindung oder Token). Zurück gehen und ein neues Label wählen. Nur wenn dieser Client dieselbe Verbindung fortsetzen soll, die Option „Bestehende Verbindung übernehmen“ nutzen.`,
  labelTakenRace: (label) => `Das Label „${label}“ wurde gerade anderweitig vergeben. Bitte im Client erneut verbinden.`,
  chooseMode: "Bitte wählen: neue Verbindung oder bestehende übernehmen.",

  pushUrgentPrefix: "Dringend: ",
  pushAsks: (label) => `${label} fragt dich`,
  pushBody: "Tippen zum Antworten.",
  reminderOneTitle: "1 Frage wartet auf dich",
  reminderManyTitle: (n) => `${n} Fragen warten auf dich`,
  reminderOneBody: (since) => `Seit ${since} · Tippen zum Antworten.`,
  reminderManyBody: (since) => `Älteste seit ${since} · Tippen zum Antworten.`,

  pushNotAvailable: "Push-Benachrichtigungen sind nicht konfiguriert.",
  pushServiceUnsupported: "Dieser Push-Dienst wird nicht unterstützt.",
  subscriptionKeysInvalid: "Ungültige Abo-Schlüssel.",
  deviceLimit: (max) => `Es sind bereits ${max} Geräte angemeldet. Bitte zuerst auf einem anderen Gerät ausschalten.`,
  voiceNotConfigured: "Spracheingabe ist nicht eingerichtet.",
  audioOnly: "Nur Audiodaten sind erlaubt.",
  recordingTooLong: "Die Aufnahme ist zu lang.",
  nothingRecordedServer: "Es wurde nichts aufgenommen.",
  voiceDailyLimit: "Tageslimit für Spracheingabe erreicht.",
  transcribeTimeout: "Die Umwandlung hat zu lange gedauert. Bitte kürzer sprechen oder erneut versuchen.",
  transcribeFailed: "Die Umwandlung ist fehlgeschlagen. Bitte erneut versuchen.",

  js: {
    newQuestion: "Neue Frage",
    draftLostConfirm: "Eine angefangene Antwort im anderen Tab kann hier nicht zwischengespeichert werden und geht beim Senden verloren. Trotzdem senden?",
    pushUnsupported:
      "Benachrichtigungen werden hier nicht unterstützt. Auf dem iPhone: Seite im Safari öffnen, Teilen, „Zum Home-Bildschirm“, dann die App vom Home-Bildschirm öffnen.",
    serverRejected: "Der Server hat die Anfrage abgelehnt.",
    pushDisable: "Benachrichtigungen ausschalten",
    pushEnable: "Benachrichtigungen einschalten",
    pushOn: "Benachrichtigungen sind eingeschaltet.",
    pushBlocked: "Benachrichtigungen sind gesperrt. Erlaube sie in den Mitteilungseinstellungen dieser App oder in den Website-Einstellungen deines Browsers.",
    pushNotAllowedYet: "Benachrichtigungen wurden noch nicht erlaubt. Tippe erneut auf »Benachrichtigungen einschalten«.",
    errorPrefix: "Fehler: ",
    unknown: "unbekannt",
    speak: "Sprechen",
    stopRecording: "Fertig",
    timeout: "Zeitüberschreitung. Bitte erneut versuchen.",
    micDenied: "Mikrofon nicht erlaubt. Bitte in den Einstellungen freigeben.",
    noMic: "Kein Mikrofon verfügbar.",
    recordingUnsupported: "Aufnahme wird hier nicht unterstützt.",
    converting: "Wird in Text umgewandelt …",
    nothingRecorded: "Es wurde nichts aufgenommen.",
    noSpeech: "Es wurde keine Sprache erkannt.",
    inserted: "Eingefügt. Kurz prüfen, dann senden.",
    recording: "Aufnahme läuft …",
    recordingFailed: "Aufnahme konnte nicht starten.",
  },
} satisfies Messages;

const enPlural = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;

const en: Messages = {
  appName: "Inbox",
  appNameLong: "Agent Inbox",
  time: (formatted) => formatted,
  timeFormat: { locale: "en-GB", timeZone: "Europe/Berlin" },
  weekday: (short) => short,

  errorTitle: "Error",
  backToInbox: "Back to the inbox",
  notFound: "Not found.",
  methodNotAllowed: "Method not allowed.",
  invalidRequest: "Invalid request.",
  csrfReload: "The request was rejected for security reasons. Please reload the page.",
  csrfReconnect: "The request was rejected for security reasons. Please connect again from the client.",
  accessNotConfigured: "Access is not configured.",
  accessForbidden: "This account is not authorized.",
  accessRequired: "Sign-in through Cloudflare Access is required.",
  invalidEntry: "Invalid entry.",

  statusOpen: "Open",
  statusAnswered: "Answered",
  statusDone: "Done",
  statusWithdrawn: "Withdrawn",
  statusExpired: "Expired",
  jobRunning: "running",
  jobOk: "succeeded",
  jobFailed: "failed",
  jobWaiting: "waiting",
  jobPaused: "paused",

  agoNow: "a few seconds ago",
  agoMinutes: (n) => `${n} min ago`,
  agoHours: (n) => `${n} hr ago`,
  agoDays: (n) => `${n} days ago`,

  inNow: "now",
  inMinutes: (n) => `in ${n} min`,
  inHours: (n) => `in ${n} hr`,
  inDays: (n) => `in ${n} days`,

  chooseAnswer: "Choose an answer",
  recommended: "Recommended",
  clearChoice: "Clear selection",
  urgent: "Urgent",
  whyIAsk: "Why I'm asking",
  suggestHeading: "How I would answer",
  whyRecommended: "Why recommended:",
  speak: "Speak",
  bringBack: "Bring back",
  later: "Later",
  asksSuffix: "is asking",
  whatHappened: "What happened",
  ownAnswerWithOption: "Your own answer or addition to the selected option",
  yourAnswer: "Your answer",
  agentResult: "What the agent did with it",
  dueAt: (formatted) => `Due: ${formatted}`,
  withoutAnswer: (text) => `Without an answer: ${text}`,

  historyDue: "Due",
  notAnswerableAnyMore: "No longer answerable.",
  lifeDone: (head) => `Done: ${head}`,
  lifeWaitingHtml: (ago, late) =>
    `Answer waiting to be picked up &middot; answered ${ago}${late ? " &middot; the agent may not come back" : ""}`,
  delivery: {
    waiting: "Waiting for the original chat",
    waking: "Notifying the chat · waiting for pickup",
    failed: "Could not resume · check the original chat",
    received: "Retrieved by the original chat · result pending",
  },
  singlePickup: "Answer retrieved · result pending",
  lifePickedHtml: (ago) => `Picked up, result pending &middot; agent last checked ${ago}`,

  jobOverdue: "overdue",
  jobSilentForHours: (n) => `silent for ${n} hr`,
  jobSilentForDays: (n) => `silent for ${n} days`,
  jobReported: "reported",
  jobNextRun: "Next run:",
  jobsEmptyHtml: "No job needs you right now. No agent is reporting running work either &ndash; agents register themselves here.",
  noJobNeedsYou: "No job needs you right now.",
  groupNeedsYou: (n) => `Needs you (${n})`,
  groupWithoutYou: (n) => `Runs without you (${n})`,
  groupResting: (n) => `Resting (${n})`,
  jobActionFailed: "Failed – look into the agent's chat",
  jobActionOverdue: "Run is overdue – check whether the agent is still running",
  jobDetails: "Details",
  jobRemove: "Remove",
  openInCodex: "Open in Codex",
  openInCodexPhoneNote: "On an iPhone this reaches the thread through Codex remote access to your computer; if that is not reachable, it may stop at the Codex overview.",
  openInClaude: "Open in Claude",
  openLink: "Open",

  kpiOpen: "Open",
  kpiUrgent: "Urgent",
  kpiLater: "Later",
  zeroOpen: "No question is waiting for you right now.",
  neverChecked: "never checked for answers",
  lastChecked: (ago) => `last checked for answers ${ago}`,
  unreadAnswers: (n) => `${enPlural(n, "answer", "answers")} not read yet`,
  neverCheckedAfterUnread: "never checked",
  lastCheckedAfterUnread: (ago) => `last checked ${ago}`,
  pickupHint: "The time shows when the agent last checked. Waiting local chats and supported ChatGPT chats or Dots with a subscription can continue automatically. Other agents read the answer on their next check.",
  tabOpen: "Open",
  tabLater: "Later",
  tabRunning: "Running",
  tabHistory: "History",
  tabsLabel: "Sections",
  kbHintHtml: "Within a question: <kbd>J</kbd> / <kbd>K</kbd> navigate &middot; <kbd>1</kbd>&ndash;<kbd>9</kbd> choose",
  emptyLater: "Nothing set aside for later.",
  emptyHistory: "Nothing answered yet.",
  moreAfterSend: (n) => `${n} more ${n === 1 ? "question" : "questions"} after sending.`,
  sendAnswers: "Send answers",
  takeSuggestions: "Accept all suggestions",
  pushEnable: "Turn on notifications",
  pushNotConfigured: "Notifications are not set up on the server.",
  signedInAs: "Signed in as",
  refresh: "Refresh",
  connections: "Connections",
  demoBannerHtml: "<strong>Demo</strong> — nothing is sent. In your own inbox the agent picks up this answer.",
  demoDeployOwn: "Deploy your own",
  demoNeedsScript: "This demo runs entirely in the browser and needs JavaScript for that. Either way, nothing is sent.",

  flashAnswered: (n) => `${enPlural(n, "answer", "answers")} sent.`,
  flashSnoozed: (n) => `${enPlural(n, "question", "questions")} moved to Later.`,
  flashRestored: (n) => `${enPlural(n, "question", "questions")} brought back.`,
  flashDuplicate: (n) => `${enPlural(n, "question was", "questions were")} already answered.`,
  flashWithdrawn: (n) => `${enPlural(n, "question was", "questions were")} withdrawn by the agent.`,
  flashJobRemoved: "Entry removed. If the agent reports again, it reappears.",
  flashExpired: (n) =>
    n === 1 ? "1 question had passed its deadline (in the history)." : `${n} questions had passed their deadline (in the history).`,
  tooMuchAtOnce: "That is too much at once. Please answer fewer questions at a time.",
  nothingEntered: "Please choose an option, enter an answer or move a question to Later.",
  tooManyItems: (max) => `Please send at most ${max} questions at a time.`,
  questionNotFound: "Question not found.",
  answerTooLong: (question, max) => `The answer is too long (question: ${question}). Please use at most ${max} characters.`,
  answerBadChars: (question) => `The answer contains invalid control characters (question: ${question}).`,
  invalidChoice: (question) => `Invalid selection (question: ${question}).`,

  connectionsTitle: "Connections",
  sparkAria: "Questions per week, last 8 weeks",
  questionsIn7Days: (n) => `${enPlural(n, "question", "questions")} in 7 days`,
  oauthConnectedHtml: (created, last) => `OAuth &middot; connected ${created} &middot; ${last}`,
  staticTokenHtml: (last) => `Static token &middot; ${last}`,
  disconnectConfirm: (label) => `Yes, disconnect “${label}”: revoke access, withdraw open questions, delete status reports.`,
  disconnectButton: "Disconnect",
  bridgeRemoval: "Delete the BRIDGE_TOKEN_HASH Worker secret to disconnect.",
  staticRemoval: "Removed only via STATIC_TOKEN_HASHES (delete the entry, set the secret again).",
  disconnectedFlash: "Connection disconnected.",
  disconnectedWithdrawn: (n) => `${enPlural(n, "open question was", "open questions were")} withdrawn.`,
  noConnections: "No connections.",
  invalidConnection: "Invalid connection.",
  confirmDisconnect: "Please confirm the disconnect explicitly.",
  connectionNotFound: "Connection not found.",
  disconnectIncomplete: "Disconnect incomplete: not all access could be revoked. Please try again.",

  consentPageTitle: "Allow connection",
  consentHeading: "Allow connection?",
  consentWantsHtml: (name) => `<strong>${name}</strong> wants to ask questions in your inbox and read the answers.`,
  publishedByHtml: (domain) => `Published by <strong>${domain}</strong>.`,
  unverifiedApp: "This app registered itself; its name is not verified.",
  redirectGoesToHtml: (host) => `Access will be sent to <strong>${host}</strong>.`,
  loopbackWarnHtml:
    "<strong>Access goes to an app on this computer.</strong> Only continue if you just started the sign-in there yourself.",
  legendConnection: "Connection",
  modeNew: "Create a new, separate connection",
  labelField: "Name of the new connection (label)",
  labelHint: "Lowercase letters, digits, dot, underscore, hyphen. Must be new: the label cannot belong to an existing connection or token.",
  modeAttachHtml: "Reuse an existing connection &ndash; sees its questions and answers",
  attachWarn:
    "Only choose this if this client should continue exactly this connection. The client's name is not verified and does not prove that it belongs to this connection.",
  approve: "Allow",
  deny: "Deny",
  authInvalid: "The authorization request is invalid, expired or was already used. Please connect again from the client.",
  clientMetadata: "The client metadata could not be fetched or verified.",
  attachMissing: "The selected connection does not exist. Go back and choose again.",
  labelInvalid: "Invalid label. Allowed: lowercase letters, digits, dot, underscore, hyphen (max. 40). Go back and correct it.",
  labelTaken: (label) =>
    `The label “${label}” is already taken (existing connection or token). Go back and choose a new label. Only if this client should continue the same connection, use the option “Reuse an existing connection”.`,
  labelTakenRace: (label) => `The label “${label}” was just taken elsewhere. Please connect again from the client.`,
  chooseMode: "Please choose: new connection or reuse an existing one.",

  pushUrgentPrefix: "Urgent: ",
  pushAsks: (label) => `${label} is asking you`,
  pushBody: "Tap to answer.",
  reminderOneTitle: "1 question is waiting for you",
  reminderManyTitle: (n) => `${n} questions are waiting for you`,
  reminderOneBody: (since) => `Since ${since} · Tap to answer.`,
  reminderManyBody: (since) => `Oldest since ${since} · Tap to answer.`,

  pushNotAvailable: "Push notifications are not configured.",
  pushServiceUnsupported: "This push service is not supported.",
  subscriptionKeysInvalid: "Invalid subscription keys.",
  deviceLimit: (max) => `${max} devices are already registered. Please turn it off on another device first.`,
  voiceNotConfigured: "Voice input is not set up.",
  audioOnly: "Only audio data is allowed.",
  recordingTooLong: "The recording is too long.",
  nothingRecordedServer: "Nothing was recorded.",
  voiceDailyLimit: "Daily limit for voice input reached.",
  transcribeTimeout: "The transcription took too long. Please speak for less time or try again.",
  transcribeFailed: "The transcription failed. Please try again.",

  js: {
    newQuestion: "New question",
    draftLostConfirm: "A started answer in the other tab cannot be kept here and will be lost when you send. Send anyway?",
    pushUnsupported:
      "Notifications are not supported here. On iPhone: open the page in Safari, tap Share, “Add to Home Screen”, then open the app from the home screen.",
    serverRejected: "The server rejected the request.",
    pushDisable: "Turn off notifications",
    pushEnable: "Turn on notifications",
    pushOn: "Notifications are on.",
    pushBlocked: "Notifications are blocked. Allow them in this app's notification settings or in your browser's site settings.",
    pushNotAllowedYet: "Notifications have not been allowed yet. Tap “Turn on notifications” again.",
    errorPrefix: "Error: ",
    unknown: "unknown",
    speak: "Speak",
    stopRecording: "Done",
    timeout: "Timed out. Please try again.",
    micDenied: "Microphone not allowed. Please allow it in the settings.",
    noMic: "No microphone available.",
    recordingUnsupported: "Recording is not supported here.",
    converting: "Converting to text …",
    nothingRecorded: "Nothing was recorded.",
    noSpeech: "No speech was recognized.",
    inserted: "Inserted. Check briefly, then send.",
    recording: "Recording …",
    recordingFailed: "Recording could not start.",
  },
};

const DICTIONARIES: Record<Lang, Messages> = { en, de };

export function messagesFor(lang: Lang): Messages {
  return DICTIONARIES[lang];
}

/** Convenience: the dictionary for the deployment's configured language. */
export function messagesOf(env: { UI_LANG?: string } | Env): Messages {
  return DICTIONARIES[langOf(env)];
}
