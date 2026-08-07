const logger = require('../config/logger');
const SmsFactory = require('./sms/SmsFactory');
const prisma = require('../config/db');

const sendSMS = async (permit_entry_id, phone, message_type, context) => {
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
      case 'escalation_family':
        messageBody =
          `URGENT — ${context.worker_phone} has not reported safely out of a manhole and is overdue. ` +
          `Location: Manhole ${context.manhole_id}${context.ward ? `, ${context.ward}` : ''}` +
          `${context.maps_link ? ` (${context.maps_link})` : ''}. ` +
          `Site supervisor: ${context.supervisor_name} (${context.supervisor_phone}) — call them for updates. ` +
          `Safety equipment check at entry: ${context.ppe_summary}. ` +
          `Emergency services and the nodal officer have been alerted.`;
        break;
      default:
        messageBody = 'System notification';
    }

    const provider = SmsFactory.getProvider();
    
    // Call the abstracted provider
    const response = await provider.send(phone, messageBody);

    // Log the SMS in the database with the provider's returned status
    await prisma.smsLog.create({
      data: {
        permit_entry_id,
        message_type,
        delivery_status: response.status,
      },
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

    return false;
  }
};

module.exports = {
  sendSMS,
};
