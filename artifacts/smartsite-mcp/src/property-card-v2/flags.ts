/** Both default OFF. With the first off nothing about the server changes. */
export function propertyCardV2Enabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return isOn(env.SMARTSITE_PROPERTY_CARD_V2);
}

/** Start the three studies when the card opens. Off (pricing not decided): studies start when the user taps. */
export function propertyCardV2Autostart(env: NodeJS.ProcessEnv = process.env): boolean {
  return isOn(env.SMARTSITE_PROPERTY_CARD_V2_AUTOSTART);
}

function isOn(v: string | undefined): boolean {
  const s = v?.trim().toLowerCase();
  return s === "1" || s === "true";
}
