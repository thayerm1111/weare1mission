const openJaw = 'M22 31C12 32 4 24 3 15L8 19 8 13 13 19 14 15 17 22 19 20 22 27Z';
const closedJaw = 'M22 32C12 31 8 23 10 14L14 17 14 9 18 13 20 7 22 19 20 17 21 25Z';
const directionMark = {
  UP: '<path d="m20.7 5.8 3.3-3.3 3.3 3.3M24 2.8v5.7"/>',
  DOWN: '<path d="m20.7 5.3 3.3 3.3 3.3-3.3M24 8.3V2.6"/>',
  WAIT: ''
};

/** Original two-jaw Cashtrap mark. The calling control supplies its visible state label. */
export function trapIcon(direction) {
  const requested = String(direction || '').toUpperCase();
  const state = Object.hasOwn(directionMark, requested) ? requested : 'WAIT';
  const open = state === 'WAIT';
  const jaw = open ? openJaw : closedJaw;
  const label = open ? 'Cashtrap open, waiting' : state === 'UP' ? 'Cashtrap closed, buy up' : 'Cashtrap closed, sell down';
  const body = open ? '<path d="M24 9v3m0 7v4"/><rect x="21.7" y="12" width="4.6" height="7" rx=".8" fill="currentColor" opacity=".56"/>' : '<path d="M24 11v2m0 11v3"/><rect x="21.9" y="13" width="4.2" height="11" rx=".9" fill="currentColor"/>';
  return '<svg class="trap-mark trap-mark--' + state.toLowerCase() + '" role="img" aria-label="' + label + '" focusable="false" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 48 40" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">' +
    '<path d="M10 32.8c3.4 2.8 8.6 4.2 14 4.2s10.6-1.4 14-4.2M21.2 34.2h5.6" opacity=".68"/>' +
    '<g fill="currentColor" fill-opacity=".22"><path d="' + jaw + '"/><path transform="translate(48) scale(-1 1)" d="' + jaw + '"/></g>' +
    '<g stroke-width="1.6">' + body + '</g><g stroke-width="2.15">' + directionMark[state] + '</g>' +
    '<path d="M18 29.6c2.3 1.7 4.5 2.6 6 2.6s3.7-.9 6-2.6" stroke-width="1.65"/></svg>';
}
