// /ads.txt tells ad buyers which ad networks may sell space on this site. AdSense warns, and can hold back
// earnings, without it. It lists only the AdSense publisher id, and is missing (404) while ads are off.
import { ADS_ON, ADSENSE_CLIENT } from "@/lib/ads";

export const dynamic = "force-static";

export function GET() {
  if (!ADS_ON) return new Response("Not found", { status: 404 });
  const pub = ADSENSE_CLIENT.replace(/^ca-/, "");
  return new Response(`google.com, ${pub}, DIRECT, f08c47fec0942fa0\n`, {
    headers: { "Content-Type": "text/plain; charset=utf-8" },
  });
}
