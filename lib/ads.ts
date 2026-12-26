// Google AdSense settings, from the AdSense dashboard. The publisher id is public (it is in every page that
// shows the ads), so it is kept here; NEXT_PUBLIC_ADSENSE_CLIENT can override it, and an empty value turns ads off.
// The sidebar ad only appears once the ad unit's slot id is set as well.

/** Publisher id, "ca-pub-" followed by 16 digits. Keep in step with next.config.mjs. */
export const PUBLISHER_ID = "ca-pub-3189771791826338";
export const ADSENSE_CLIENT = (process.env.NEXT_PUBLIC_ADSENSE_CLIENT ?? PUBLISHER_ID).trim();
/** Id of the display ad unit shown in the sidebar on wide screens. */
export const ADSENSE_SLOT = process.env.NEXT_PUBLIC_ADSENSE_SLOT?.trim() || "";

export const ADS_ON = /^ca-pub-\d{10,20}$/.test(ADSENSE_CLIENT);
