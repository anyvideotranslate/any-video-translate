/** Server-managed alert destination, explicitly approved by the owner.
 * It is separate from the sign-in email and never grants administrator access.
 */
export function senderEmailAddress(sender: string) {
  const match = /^(?:[^<>\r\n]+ <([^<>\s]+)>|([^<>\s]+))$/.exec(sender);
  const address = match?.[1] ?? match?.[2];
  if (!address || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(address) || sender.length > 320)
    throw new Error("Enter an email address on your verified sending domain.");
  return address;
}

export function ownerAlertConfiguration() {
  const sender = process.env.OWNER_ALERT_FROM?.trim();
  const recipient = process.env.OWNER_ALERT_TO?.trim().toLowerCase();
  if (!sender && !recipient) return undefined;
  if (!sender || !recipient || senderEmailAddress(recipient) !== recipient)
    throw new Error("Owner alert sender and recipient must both be configured.");
  senderEmailAddress(sender);
  return { sender, recipient };
}

type Owner = {
  banned?: boolean;
  locked?: boolean;
  primaryEmailAddress?: {
    emailAddress: string;
    verification?: { status: string } | null;
  } | null;
};

export function isVerifiedAlertOwner(owner: Owner) {
  return !owner.banned && !owner.locked &&
    owner.primaryEmailAddress?.verification?.status === "verified" &&
    owner.primaryEmailAddress.emailAddress.toLowerCase() === "admin@anyvideotranslate.com";
}

export function ownerAlertRecipientAllowed(owner: Owner, recipient: string) {
  if (!isVerifiedAlertOwner(owner)) return false;
  const address = recipient.toLowerCase();
  return address === owner.primaryEmailAddress!.emailAddress.toLowerCase() ||
    address === ownerAlertConfiguration()?.recipient;
}
