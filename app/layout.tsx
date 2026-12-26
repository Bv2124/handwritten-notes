import type { Metadata, Viewport } from "next";
import { Figtree } from "next/font/google";
import { ADS_ON, ADSENSE_CLIENT } from "@/lib/ads";
import "./globals.css";

const ui = Figtree({ subsets: ["latin"], weight: ["400", "500", "600"] });

const description = "Type your notes. Get them back in your handwriting.";

// No metadataBase: on Vercel, Next.js fills it from the production URL for the og:image link.
export const metadata: Metadata = {
  title: "Write4U",
  description,
  manifest: "/site.webmanifest",
  icons: {
    icon: [
      { url: "/favicon.ico", sizes: "any" },
      { url: "/favicon.svg", type: "image/svg+xml" },
      { url: "/favicon-32x32.png", sizes: "32x32", type: "image/png" },
      { url: "/favicon-16x16.png", sizes: "16x16", type: "image/png" },
    ],
    apple: "/apple-touch-icon.png",
  },
  openGraph: {
    title: "Write4U",
    description,
    images: [{ url: "/og-image.png", width: 1200, height: 630 }],
  },
  twitter: { card: "summary_large_image", images: ["/og-image.png"] },
  // Lets AdSense confirm the site belongs to this publisher.
  ...(ADS_ON ? { other: { "google-adsense-account": ADSENSE_CLIENT } } : {}),
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
  themeColor: "#1D35B8",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body className={ADS_ON ? `${ui.className} has-ads` : ui.className}>
        {/* The AdSense loader, in the page itself so AdSense can find it when it checks the site. Also shows
            Google's consent message to visitors who must be asked first, once that is turned on in AdSense. */}
        {ADS_ON && (
          <script async src={`https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js?client=${ADSENSE_CLIENT}`} crossOrigin="anonymous" />
        )}
        {children}
      </body>
    </html>
  );
}
