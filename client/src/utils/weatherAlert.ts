import type { WeatherAlert } from '../../../shared/types';

function collapseWhitespace(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

function extractFallbackDescriptionGist(description: string): string | null {
  const trimmed = description.trim();
  if (!trimmed) return null;

  const whatMatch = trimmed.match(
    /(?:^|\n)\s*\*\s*WHAT\.\.\.([\s\S]*?)(?=\n\s*\*\s*[A-Z][A-Z /]+\.\.\.|$)/i
  );
  if (whatMatch?.[1]) {
    const what = collapseWhitespace(whatMatch[1]);
    if (what) return what;
  }

  const withoutHeader = trimmed.replace(/^\.{3}[^\n]{8,160}?\.{3}\s*/, '').trim();
  const firstParagraph = withoutHeader
    .split(/\n\s*\n/)
    .map((p) => collapseWhitespace(p.replace(/^\.+/, '').trim()))
    .find((p) => p.length > 0);
  if (!firstParagraph) return null;

  const firstSentence = firstParagraph.match(/[^.!?]+(?:[.!?]+|$)/)?.[0]?.trim() || firstParagraph;
  if (firstSentence.length <= 190) return firstSentence;
  return `${firstSentence.slice(0, 189).trimEnd()}…`;
}

export function getWeatherAlertGist(alert: WeatherAlert): string | null {
  const eventLower = alert.event.trim().toLowerCase();

  const summary = alert.summary?.trim();
  if (summary && summary.toLowerCase() !== eventLower) {
    return summary;
  }

  if (alert.description?.trim()) {
    const descGist = extractFallbackDescriptionGist(alert.description);
    if (descGist && descGist.toLowerCase() !== eventLower) {
      return descGist;
    }
  }

  const headline = alert.headline?.trim();
  if (headline && headline.toLowerCase() !== eventLower) {
    return headline;
  }

  return null;
}

export function getWeatherAlertTooltip(alert: WeatherAlert): string {
  const parts: string[] = [];
  const headline = alert.headline?.trim();
  const description = alert.description?.trim();

  if (headline) {
    parts.push(headline);
  } else {
    parts.push(alert.event);
  }

  if (description) {
    parts.push(description);
  }

  return parts.join('\n\n');
}
