// Converts the handful of raw/technical error strings that can reach a
// supervisor's screen (a network fetch failure, a validation regex message
// meant for a developer) into plain language. Deliberately narrow: most
// backend error messages in this app (e.g. "This manhole already has an
// active work order") are already written for a human, so this only rewrites
// the specific technical-sounding ones, and passes everything else through
// unchanged rather than guessing at a rewrite that might be wrong.
const REPLACEMENTS = [
  [/failed to fetch|network request failed|networkerror/i, 'Could not reach the server. Check your connection and try again.'],
  [/^\s*request failed \(\d+\)\s*$/i, 'The server didn\'t respond as expected. Please try again.'],
  [/worker phone must be a valid format.*/i, 'Enter the worker\'s phone number in a valid format, e.g. +919876543210.'],
  [/emergency phone must be a valid format.*/i, 'Enter the emergency contact number in a valid format, e.g. +919876543210.'],
  [/live photo upload is required\.?/i, 'A photo is required before you can continue.'],
];

export function toPlainErrorMessage(message) {
  if (!message) return 'Something went wrong. Please try again.';
  for (const [pattern, plain] of REPLACEMENTS) {
    if (pattern.test(message)) return plain;
  }
  return message;
}
