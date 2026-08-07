const SmsProviderInterface = require('./SmsProviderInterface');
const logger = require('../../../config/logger');
const { normalizePhone } = require('../../../utils/phone');

const FAST2SMS_URL = 'https://www.fast2sms.com/dev/bulkV2';

// Retry policy: 3 attempts total, exponential backoff between them. Applies
// only to the network/API call itself — a phone number that fails
// normalization is rejected immediately, before attempt 1, since no amount
// of retrying makes an unparseable number deliverable.
const MAX_ATTEMPTS = 3;
const BASE_BACKOFF_MS = 500;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Any character outside the GSM-7 range (which covers plain ASCII English)
// means the message needs Fast2SMS's "unicode" language mode — sending
// Devanagari (or any other non-GSM-7 script) under "english" gets
// mis-encoded or rejected by the carrier. Detected from the message content
// itself rather than the message_type, so this stays correct automatically
// regardless of which templates are English vs. translated, without
// smsService.js needing to know or declare anything about encoding.
const isAsciiOnly = (text) => /^[\x00-\x7F]*$/.test(text);

class Fast2SmsProvider extends SmsProviderInterface {
  constructor() {
    super();
    this.apiKey = process.env.FAST2SMS_API_KEY;
    this.route = process.env.FAST2SMS_ROUTE || 'q';
    // Optional: Fast2SMS only honors a custom alphanumeric sender id on a
    // DLT-registered route (route=dlt) — see the module-level note in
    // smsService.js's SMS_PROVIDER config docs. Included whenever set,
    // regardless of route, since the API simply ignores it on routes that
    // don't use it; this is what lets FAST2SMS_ROUTE be switched to 'dlt'
    // later (once DLT registration is complete) with no code change.
    this.senderId = process.env.FAST2SMS_SENDER_ID || null;
  }

  // Never throws — every path resolves to { success, status, error? }, the
  // same contract MockProvider follows, so smsService.js's caller-side
  // handling (write an SmsLog row, never let an SMS failure interrupt the
  // permit/escalation/evidence flow it was called from) doesn't need to
  // know or care which provider is active.
  async send(to, message) {
    if (!this.apiKey) {
      const error = 'FAST2SMS_API_KEY is not set.';
      logger.error(`[FAST2SMS] ${error}`);
      return { success: false, status: 'failed', error };
    }

    // Accepts "9876543210", "+919876543210", "919876543210", and anything
    // with stray spaces/punctuation in between — normalizePhone reduces to
    // the bare 10-digit subscriber number Fast2SMS's `numbers` param
    // expects, or null if it can't. Rejected here, before any network call
    // or retry, rather than letting Fast2SMS's API reject it after 3 wasted
    // attempts.
    const numbers = normalizePhone(to);
    if (!numbers) {
      const error = `Invalid phone number format: "${to}".`;
      logger.error(`[FAST2SMS] ${error}`);
      return { success: false, status: 'failed', error };
    }

    const payload = {
      route: this.route,
      message,
      language: isAsciiOnly(message) ? 'english' : 'unicode',
      flash: 0,
      numbers,
    };
    if (this.senderId) payload.sender_id = this.senderId;

    let lastError = null;

    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
      try {
        logger.info(`[FAST2SMS] Sending to ${numbers} (attempt ${attempt}/${MAX_ATTEMPTS})...`);

        const res = await fetch(FAST2SMS_URL, {
          method: 'POST',
          headers: {
            Authorization: this.apiKey,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify(payload),
        });

        const data = await res.json();

        if (!res.ok || data.return !== true) {
          throw new Error(data?.message?.join?.(', ') || data?.message || `HTTP ${res.status}`);
        }

        logger.info(`[FAST2SMS] Delivered to ${numbers} on attempt ${attempt}. request_id=${data.request_id || 'n/a'}`);
        return { success: true, status: 'sent', response: data };
      } catch (error) {
        lastError = error;
        logger.warn(`[FAST2SMS] Attempt ${attempt}/${MAX_ATTEMPTS} failed for ${numbers}: ${error.message}`);

        if (attempt < MAX_ATTEMPTS) {
          const backoff = BASE_BACKOFF_MS * 2 ** (attempt - 1); // 500ms, 1000ms
          await sleep(backoff);
        }
      }
    }

    logger.error(`[FAST2SMS] All ${MAX_ATTEMPTS} attempts failed for ${numbers}: ${lastError.message}`);
    return { success: false, status: 'failed', error: lastError.message };
  }
}

module.exports = Fast2SmsProvider;
