import type { WeatherAlert, WeatherAlertSeverity } from '../../../shared/types.js';
import { CacheStore, roundCoord } from '../cache.js';

const NWS_TTL_SEC = 900; // 15 minutes
const SUMMARY_MAX_LEN = 190;

const SEVERITY_RANK: Record<WeatherAlertSeverity, number> = {
  Extreme: 0,
  Severe: 1,
  Moderate: 2,
  Minor: 3,
  Unknown: 4,
};

function normalizeSeverity(raw?: string): WeatherAlertSeverity {
  if (raw === 'Extreme' || raw === 'Severe' || raw === 'Moderate' || raw === 'Minor') {
    return raw;
  }
  return 'Unknown';
}

export interface NwsAlertProperties {
  id?: string;
  event?: string;
  headline?: string;
  description?: string;
  instruction?: string | null;
  severity?: string;
  urgency?: string;
  onset?: string;
  effective?: string;
  expires?: string;
  ends?: string;
  areaDesc?: string;
  status?: string;
  parameters?: {
    NWSheadline?: string[];
    [key: string]: unknown;
  };
}

interface NwsAlertsResponse {
  features?: Array<{
    id?: string;
    properties?: NwsAlertProperties;
  }>;
}

const PROPER_CASE_WORDS: Record<string, string> = {
  monday: 'Monday',
  tuesday: 'Tuesday',
  wednesday: 'Wednesday',
  thursday: 'Thursday',
  friday: 'Friday',
  saturday: 'Saturday',
  sunday: 'Sunday',
  january: 'January',
  february: 'February',
  march: 'March',
  april: 'April',
  june: 'June',
  july: 'July',
  august: 'August',
  september: 'September',
  october: 'October',
  november: 'November',
  december: 'December',
  am: 'AM',
  pm: 'PM',
  est: 'EST',
  edt: 'EDT',
  cst: 'CST',
  cdt: 'CDT',
  mst: 'MST',
  mdt: 'MDT',
  pst: 'PST',
  pdt: 'PDT',
  akst: 'AKST',
  akdt: 'AKDT',
  hst: 'HST',
  utc: 'UTC',
  nws: 'NWS',
  uv: 'UV',
  aqi: 'AQI',
};

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function collapseWhitespace(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

function capitalizeFirst(text: string): string {
  if (!text) return text;
  return text.charAt(0).toUpperCase() + text.slice(1);
}

export function humanizeAllCaps(raw: string): string {
  const cleaned = collapseWhitespace(raw);
  if (!cleaned) return '';

  const letters = cleaned.match(/[A-Za-z]/g) ?? [];
  if (letters.length < 4) return cleaned;
  const upperCount = letters.filter((ch) => ch >= 'A' && ch <= 'Z').length;
  if (upperCount / letters.length < 0.75) {
    return cleaned;
  }

  let result = cleaned.toLowerCase();

  // Format NWS 3/4-digit times like "730 am" -> "7:30 am" before token casing
  result = result.replace(/\b([1-9]|1[0-2])([0-5]\d)\s+(am|pm)\b/gi, '$1:$2 $3');

  // Restore proper case for days, months, time zones, and common acronyms
  result = result.replace(/\b[a-z]+\b/g, (word) => PROPER_CASE_WORDS[word] ?? word);

  // Restore highway designations like I-25, US-285, NM-14
  result = result.replace(
    /\b(i|us|sr|nm|co|az|tx|ut|ca|nv|wy|mt|id|wa|or|ak)-(\d+[a-z]?)\b/gi,
    (_m, prefix: string, num: string) => `${prefix.toUpperCase()}-${num.toUpperCase()}`
  );

  // Capitalize the start of the string and each sentence
  result = capitalizeFirst(result).replace(
    /([.!?]\s+)([a-z])/g,
    (_m, sep: string, ch: string) => `${sep}${ch.toUpperCase()}`
  );

  return result;
}

function truncateGist(text: string, maxLen = SUMMARY_MAX_LEN): string {
  const cleaned = collapseWhitespace(text);
  if (cleaned.length <= maxLen) return cleaned;

  // Prefer ending on a sentence boundary if one falls in a reasonable range
  const window = cleaned.slice(0, maxLen + 1);
  const sentenceBreak = Math.max(
    window.lastIndexOf('. '),
    window.lastIndexOf('! '),
    window.lastIndexOf('? ')
  );
  if (sentenceBreak >= 55) {
    return window.slice(0, sentenceBreak + 1).trim();
  }

  const wordBreak = cleaned.lastIndexOf(' ', maxLen - 1);
  const cut = wordBreak >= 40 ? wordBreak : maxLen - 1;
  return `${cleaned.slice(0, cut).replace(/[,;:\-–—\s]+$/, '')}…`;
}

function isBoilerplateClause(clause: string, event: string): boolean {
  const normalized = collapseWhitespace(clause).replace(/^\.+|\.+$/g, '').trim();
  if (!normalized) return true;

  const lower = normalized.toLowerCase();
  const eventLower = event.trim().toLowerCase();
  if (lower === eventLower) return true;

  const eventPattern = escapeRegex(eventLower);
  if (
    new RegExp(
      `^(?:the\\s+)?${eventPattern}\\s+(?:is\\s+|now\\s+|remains\\s+)?(?:in\\s+effect|issued|cancelled|canceled|expired|extended|continues|has\\s+expired|will\\s+expire)\\b`,
      'i'
    ).test(lower)
  ) {
    return true;
  }

  // Generic "<Alert Type> remains in effect / in effect / issued ..." boilerplate
  if (
    /^(?:the\s+)?[a-z\s]{3,40}\s+(?:warning|watch|advisory|statement)\s+(?:is\s+|now\s+|remains\s+)?(?:in\s+effect|issued|cancelled|canceled|expired|extended)\b/i.test(
      lower
    )
  ) {
    return true;
  }

  return false;
}

function extractBulletSection(description: string, label: string): string | null {
  const regex = new RegExp(
    `(?:^|\\n)\\s*\\*\\s*${label}\\.\\.\\.([\\s\\S]*?)(?=\\n\\s*\\*\\s*[A-Z][A-Z /]+\\.\\.\\.|$)`,
    'i'
  );
  const match = description.match(regex);
  if (!match?.[1]) return null;
  const text = collapseWhitespace(match[1]);
  return text || null;
}

function extractEventSpecificClause(sectionText: string, event: string): string {
  const eventPattern = escapeRegex(event.trim());
  const match = sectionText.match(
    new RegExp(`For\\s+(?:the\\s+)?${eventPattern},\\s+([\\s\\S]*?)(?=\\s+For\\s+(?:the\\s+)?[A-Z]|$)`, 'i')
  );
  if (match?.[1]) {
    return capitalizeFirst(match[1].trim());
  }
  return sectionText;
}

function extractFirstSentences(text: string, maxLen = SUMMARY_MAX_LEN): string {
  const cleaned = collapseWhitespace(text);
  if (!cleaned) return '';

  const sentences = cleaned.match(/[^.!?]+(?:[.!?]+|$)/g)?.map((s) => s.trim()).filter(Boolean) ?? [cleaned];
  if (sentences.length === 0) return truncateGist(cleaned, maxLen);

  let combined = sentences[0];
  if (sentences.length > 1 && combined.length < 75) {
    const withSecond = `${combined} ${sentences[1]}`;
    if (withSecond.length <= maxLen) {
      combined = withSecond;
    }
  }
  return truncateGist(combined, maxLen);
}

function extractDescriptionGist(description: string, event: string): string | null {
  const trimmed = description.trim();
  if (!trimmed) return null;

  // 1. Structured NWS bullet format (* WHAT... / * WHEN...)
  const rawWhat = extractBulletSection(trimmed, 'WHAT');
  if (rawWhat) {
    const what = extractEventSpecificClause(rawWhat, event);
    const rawWhen = extractBulletSection(trimmed, 'WHEN');
    const when = rawWhen ? extractEventSpecificClause(rawWhen, event) : null;

    if (when && when.length <= 65) {
      const whatBase = what.replace(/\.+$/, '');
      const whenBase = when.replace(/\.+$/, '');
      const combined = `${whatBase} (${whenBase})`;
      if (combined.length <= SUMMARY_MAX_LEN && !whatBase.toLowerCase().includes(whenBase.toLowerCase())) {
        return combined;
      }
    }
    return truncateGist(what);
  }

  // 2. Narrative format (e.g. Special Weather Statement, ...HEADER... lead-in)
  let headerFallback: string | null = null;
  let body = trimmed;

  const headerMatch = body.match(/^\.{3}([^\n]{8,160}?)\.{3}\s*/);
  if (headerMatch?.[1]) {
    headerFallback = humanizeAllCaps(headerMatch[1]);
    body = body.slice(headerMatch[0].length).trim();
  }

  // Split into paragraphs and find the first substantive narrative paragraph
  const paragraphs = body
    .split(/\n\s*\n/)
    .map((p) => collapseWhitespace(p.replace(/^\.+/, '').trim()))
    .filter(
      (p) =>
        p.length > 0 &&
        !/^locations\s+impacted\s+include/i.test(p) &&
        !/^precautionary\/preparedness\s+actions/i.test(p) &&
        !/^&&/.test(p)
    );

  if (paragraphs.length > 0) {
    let lead = paragraphs[0];
    // Strip leading short-fuse radar timestamp prefix like "At 537 AM MST, " or "At 5:37 AM MST, "
    lead = lead.replace(
      /^At\s+\d{1,2}:?\d{2}\s+[AP]M\s+[A-Z]{2,4},\s+/i,
      ''
    );
    lead = capitalizeFirst(humanizeAllCaps(lead));
    const gist = extractFirstSentences(lead);
    if (gist) return gist;
  }

  return headerFallback ? truncateGist(headerFallback) : null;
}

function extractNwsHeadlineGist(nwsHeadlines: string[] | undefined, event: string): string | null {
  if (!Array.isArray(nwsHeadlines)) return null;

  for (const rawEntry of nwsHeadlines) {
    if (typeof rawEntry !== 'string') continue;
    const cleaned = collapseWhitespace(rawEntry).replace(/^\.{3}\s*|\s*\.{3}$/g, '').trim();
    if (!cleaned) continue;

    // Multi-clause headlines joined with "... ..." where every clause is boilerplate
    const clauses = cleaned.split(/\.{3}\s*\.{3}/).map((c) => c.trim()).filter(Boolean);
    if (clauses.every((c) => isBoilerplateClause(c, event))) {
      continue;
    }

    // Skip noisy county-enumeration headlines (e.g. "SNOW SHOWERS WILL IMPACT A...B...C COUNTIES")
    const ellipsisCount = (cleaned.match(/\.{3}/g) ?? []).length;
    if (ellipsisCount >= 2) {
      continue;
    }

    return truncateGist(humanizeAllCaps(cleaned));
  }

  return null;
}

export function extractAlertSummary(props: NwsAlertProperties): string | undefined {
  const event = props.event?.trim() || '';
  const description = props.description?.trim() || '';

  // 1. Structured * WHAT... bullets are the most concrete summary for advisories/warnings
  if (description && /(?:^|\n)\s*\*\s*WHAT\.\.\./i.test(description)) {
    const bulletGist = extractDescriptionGist(description, event);
    if (bulletGist) return bulletGist;
  }

  // 2. Substantive NWSheadline parameter (ideal for Special Weather Statements)
  const nwsHeadlineGist = extractNwsHeadlineGist(props.parameters?.NWSheadline, event);
  if (nwsHeadlineGist) return nwsHeadlineGist;

  // 3. Narrative description lead-in / first sentence(s)
  if (description) {
    const descGist = extractDescriptionGist(description, event);
    if (descGist) return descGist;
  }

  // 4. Non-boilerplate headline fallback
  const headline = props.headline?.trim();
  if (headline && !isBoilerplateClause(headline, event)) {
    return truncateGist(humanizeAllCaps(headline));
  }

  return undefined;
}

export async function resolveAlerts(
  lat: number,
  lon: number,
  cache: CacheStore,
  options?: { force?: boolean; fetchFn?: typeof fetch }
): Promise<WeatherAlert[]> {
  const fetchFn = options?.fetchFn ?? fetch;
  const cacheKey = `alerts:nws:v2:${roundCoord(lat)},${roundCoord(lon)}`;

  if (!options?.force) {
    const cached = await cache.getJson<WeatherAlert[]>(cacheKey);
    if (cached) return cached;
  }

  const url = `https://api.weather.gov/alerts/active?point=${lat.toFixed(4)},${lon.toFixed(4)}`;
  const res = await fetchFn(url, {
    headers: {
      Accept: 'application/geo+json',
      'User-Agent': 'HomeboardCloudAPI/1.0 (https://github.com/bsharpe/homeboard)',
    },
  });

  // Non-US coordinates return 400/404 from NWS; treat cleanly as no NWS alerts
  if (res.status === 400 || res.status === 404) {
    await cache.setJson(cacheKey, [], NWS_TTL_SEC);
    return [];
  }
  if (!res.ok) {
    throw new Error(`NWS Alerts returned HTTP ${res.status}`);
  }

  const raw = (await res.json()) as NwsAlertsResponse;
  const seen = new Set<string>();
  const alerts: WeatherAlert[] = [];

  for (const feature of raw.features ?? []) {
    const props = feature.properties;
    if (!props || props.status === 'Test') continue;
    const event = props.event?.trim();
    if (!event) continue;

    const id = props.id || feature.id || `${event}:${props.onset ?? props.effective ?? ''}`;
    if (seen.has(id)) continue;
    seen.add(id);

    const description = props.description?.trim() || undefined;
    const summary = extractAlertSummary(props);

    alerts.push({
      id,
      event,
      headline: props.headline?.trim() || event,
      ...(summary ? { summary } : {}),
      ...(description ? { description } : {}),
      severity: normalizeSeverity(props.severity),
      urgency: props.urgency,
      startsAt: props.onset || props.effective,
      expiresAt: props.ends || props.expires,
      areaDesc: props.areaDesc,
    });
  }

  alerts.sort((a, b) => SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity]);
  const topAlerts = alerts.slice(0, 5);
  await cache.setJson(cacheKey, topAlerts, NWS_TTL_SEC);
  return topAlerts;
}
