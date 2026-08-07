const logger = require('../config/logger');
const SmsFactory = require('./sms/SmsFactory');
const prisma = require('../config/db');

const sendSMS = async (permit_entry_id, phone, message_type, context) => {
  // Resolved once and reused by both the success and failure logging below,
  // rather than re-instantiating a provider a second time just to name it
  // in the catch branch.
  let providerName = 'unknown';
  try {
    let messageBody = '';

    switch (message_type) {
      // Worker-facing messages only — entry (duty-of-care) and exit (carries
      // the confirmation link) are the two SMS a worker themself receives
      // and is expected to read/act on, so these are in Hindi. Everything
      // else below (supervisor/nodal escalation alerts, the family alert)
      // stays English on purpose — those go to operational roles, not the
      // worker. Same structure/placeholders as before: manhole id and the
      // confirmation link are still interpolated at the same position,
      // untranslated (an id and a URL aren't language-dependent content).
      case 'entry':
        // sos_link is appended as a second, plain-language sentence rather
        // than folded into the Hindi duty-of-care line above — the SOS
        // action itself (tap here if you have a problem) needs to be
        // unambiguous to a worker skimming the message, and the exact
        // English wording is what's specified for this link. The link
        // itself is untranslated for the same reason as the manhole id: a
        // URL isn't language-dependent content.
        messageBody = `कर्तव्य सूचना: आपने मैनहोल ${context.manhole_id} में प्रवेश किया है। सुरक्षित रहें।${context.sos_link ? ` Having a problem? Tap here: ${context.sos_link}` : ''}`;
        break;
      case 'exit':
        messageBody = `कृपया इस लिंक का उपयोग करके मैनहोल ${context.manhole_id} से अपनी निकासी की पुष्टि करें: ${context.link}`;
        break;
      case 'reminder':
        messageBody = `REMINDER: You have been in Manhole ${context.manhole_id} for a while. Please exit safely soon.`;
        break;
      case 'escalation_supervisor':
        messageBody = `ALERT: Manhole ${context.manhole_id} (Permit ${permit_entry_id}) has exceeded the time limit. Please check on the worker (${context.worker_phone}).${context.ack_link ? ` Tap to confirm you've seen this: ${context.ack_link}` : ''}`;
        break;
      case 'escalation_nodal':
        messageBody = `CRITICAL ESCALATION: Manhole ${context.manhole_id} (Permit ${permit_entry_id}) is severely overdue. Worker: ${context.worker_phone}${context.emergency_contact_phone ? `, Emergency contact: ${context.emergency_contact_phone}` : ''}. Immediate action required.${context.ack_link ? ` Tap to confirm you've seen this: ${context.ack_link}` : ''}`;
        break;
      // Sent to the worker's registered emergency contact at the same moment
      // the nodal officer is alerted, not after. The family finding out only
      // once the official chain has finished reacting is exactly the failure
      // this system exists to prevent — so the two messages go out together.
      //
      // Content differs from the nodal message in kind, not just tone: a family
      // member needs the things that let them act or verify (where the site is,
      // who is responsible and how to reach them, and whether the worker went
      // in properly equipped), not the permit's internal state. Written in
      // plain language for that reason, and it deliberately does NOT carry an
      // ack link — acknowledgement is an operational signal from the response
      // chain, and nothing about a family member's reply should read as
      // "someone is handling it".
      // Extended (Digital Evidence Package feature) to carry the secure
      // evidence report link plus entry/expected-exit timestamps, on top of
      // the original supervisor/maps/PPE context this template already
      // carried — those weren't in the requested format's field list, but
      // dropping them would be a real regression for anyone reading this on
      // the worst day of their life, so they stay as a compact addendum
      // rather than being replaced. "Worker: {Name}" from the requested
      // format is rendered as the worker's phone number instead — this
      // system captures worker identity as a phone number only, no name
      // field exists to fill that placeholder with.
      case 'escalation_family':
        messageBody =
          `⚠️ MANHOLESAFE EMERGENCY ALERT\n\n` +
          `This is an automated emergency notification.\n\n` +
          `The worker registered under your emergency contact has exceeded the permitted confined-space working duration. Emergency response has been initiated.\n\n` +
          `Evidence of Work Report:\n${context.evidence_url || 'Not available'}\n\n` +
          `Worker:\n${context.worker_phone}\n\n` +
          `Location:\n${context.manhole_id}${context.ward ? ` - ${context.ward}` : ''}\n\n` +
          `Entry Time:\n${context.entry_time || 'Not recorded'}\n\n` +
          `Expected Exit:\n${context.expected_exit_time || 'Not specified'}\n\n` +
          `Please immediately contact the contractor or municipal emergency services if required.\n\n` +
          (context.supervisor_name
            ? `Site supervisor: ${context.supervisor_name} (${context.supervisor_phone}). `
            : '') +
          (context.maps_link ? `Map: ${context.maps_link}. ` : '') +
          `Safety equipment check at entry: ${context.ppe_summary}.\n\n` +
          `This is an automatically generated safety alert from ManholeSafe.`;
        break;
      default:
        messageBody = 'System notification';
    }

    const provider = SmsFactory.getProvider();
    providerName = provider.constructor.name;

    // Call the abstracted provider
    const response = await provider.send(phone, messageBody);

    // Log the SMS in the database with the provider's returned status — the
    // SmsLog model itself is unchanged (permit_entry_id, message_type,
    // delivery_status, sent_at), reused exactly as it already was.
    await prisma.smsLog.create({
      data: {
        permit_entry_id,
        message_type,
        delivery_status: response.status,
      },
    });

    // Recipient number, provider, the raw provider response, and a failure
    // reason (when present) aren't columns on SmsLog — adding them would be
    // a schema change, which this pass is explicitly not allowed to make.
    // They're recorded here instead as one structured log line per send,
    // alongside the DB row, so every field this feature needs to audit is
    // still captured and searchable without touching the schema.
    logger.info('[SMS AUDIT]', {
      permit_entry_id,
      recipient: phone,
      message_type,
      provider: providerName,
      delivery_status: response.status,
      provider_response: response.response ?? null,
      failure_reason: response.success ? null : response.error || null,
      timestamp: new Date().toISOString(),
    });

    return response.success;
  } catch (error) {
    logger.error(`SMS Service Error: ${error.message}`);

    // Log the failed SMS
    try {
      await prisma.smsLog.create({
        data: {
          permit_entry_id,
          message_type,
          delivery_status: 'failed',
        },
      });
    } catch (dbError) {
       logger.error(`Failed to record SMS failure in DB: ${dbError.message}`);
    }

    logger.info('[SMS AUDIT]', {
      permit_entry_id,
      recipient: phone,
      message_type,
      provider: providerName,
      delivery_status: 'failed',
      provider_response: null,
      failure_reason: error.message,
      timestamp: new Date().toISOString(),
    });

    return false;
  }
};

module.exports = {
  sendSMS,
};
