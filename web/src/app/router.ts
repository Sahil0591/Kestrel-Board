// Hash routing between the three pages: #/live (default), #/play, #/review.

export type Route = 'live' | 'play' | 'review';

export const ROUTES: readonly Route[] = ['live', 'play', 'review'];

export const ROUTE_LABELS: Record<Route, string> = {
  live: 'Live',
  play: 'Play',
  review: 'Review',
};

/** Route for a location hash; unknown or empty hashes fall back to Live. */
export function routeFromHash(hash: string): Route {
  const name = /^#\/([a-z]+)\/?$/i.exec(hash.trim())?.[1]?.toLowerCase();
  return name !== undefined && (ROUTES as readonly string[]).includes(name)
    ? (name as Route)
    : 'live';
}

export function hashForRoute(route: Route): string {
  return `#/${route}`;
}
