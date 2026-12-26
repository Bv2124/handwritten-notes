import type { Metadata } from "next";
import Link from "next/link";
import { ADS_ON } from "@/lib/ads";

export const metadata: Metadata = {
  title: "Privacy policy · Write4U",
  description: "What Write4U keeps, where it is kept, and how the ads on the site use cookies.",
};

const UPDATED = "26 December 2026";

export default function Privacy() {
  return (
    <main className="legal">
      <p>
        <Link href="/">← Back to Write4U</Link>
      </p>
      <h1>Privacy policy</h1>
      <p className="muted">Last updated {UPDATED}</p>

      <h2>In short</h2>
      <p>
        Write4U has no accounts and no server copy of your work. Everything you type, upload or create is processed in your own browser and
        kept only on your device. {ADS_ON && "The site shows ads from Google AdSense, and Google may use cookies to choose them."}
      </p>

      <h2>What Write4U keeps, and where</h2>
      <p>These are stored in your browser’s own storage on your device, and are never sent to us or anyone else:</p>
      <ul>
        <li>The text you write on the Handwriting tab and its page options.</li>
        <li>Your title page details (name, register number, university, department) and your one-click preset.</li>
        <li>Handwriting fonts you make from your own writing, and any title page you upload.</li>
        <li>A saved signature and saved PDF workflows, if you create them.</li>
      </ul>
      <p>
        Files you open in the PDF &amp; Word tools are read and changed in your browser and are not uploaded. The camera, when you use Scan to
        PDF, is used only on your device. Text recognition and translation also run on your device.
      </p>
      <p>
        You can see and delete all of this at any time on the <Link href="/">Your data</Link> tab, or by clearing this site’s data in your browser.
        Because there is no other copy, deleted data can’t be recovered.
      </p>

      {ADS_ON && (
        <>
          <h2>Advertising and cookies</h2>
          <p>
            Write4U is free to use because of advertising. Ads are provided by Google AdSense. To show them, the page loads Google’s ad code,
            which can set and read cookies and similar identifiers on your device.
          </p>
          <ul>
            <li>
              Third-party vendors, including Google, use cookies to serve ads based on your prior visits to this website or other websites.
            </li>
            <li>
              Google’s use of advertising cookies enables it and its partners to serve ads to you based on your visits to this site and/or
              other sites on the Internet.
            </li>
            <li>
              You may opt out of personalised advertising by visiting{" "}
              <a href="https://adssettings.google.com" target="_blank" rel="noopener noreferrer">
                Google’s Ads Settings
              </a>
              . You can also opt out of some third-party vendors’ use of cookies for personalised advertising at{" "}
              <a href="https://www.aboutads.info/choices/" target="_blank" rel="noopener noreferrer">
                aboutads.info
              </a>
              .
            </li>
            <li>
              Learn{" "}
              <a href="https://policies.google.com/technologies/partner-sites" target="_blank" rel="noopener noreferrer">
                how Google uses information from sites that use its services
              </a>
              .
            </li>
          </ul>
          <p>
            If you are in the European Economic Area, the United Kingdom or Switzerland, you are asked for your consent before personalised
            ads and their cookies are used. You can change or withdraw your choice at any time with “Privacy and cookie settings” at the
            bottom of the page.
          </p>
          <p>Your text, files and details are never shared with Google or any advertiser.</p>
        </>
      )}

      <h2>Hosting</h2>
      <p>
        The site is hosted by Vercel. Like any web host, Vercel receives the technical information your browser sends when it loads the
        site, such as your IP address and browser type, to deliver the pages and keep the service secure. Write4U itself does not use
        analytics or keep visitor logs.
      </p>

      <h2>Children</h2>
      <p>Write4U is not directed at children under 13 and does not knowingly collect personal information from them.</p>

      <h2>Changes</h2>
      <p>If this policy changes, the new version will be posted on this page with a new date.</p>

      <h2>Contact</h2>
      <p>
        Questions about this policy can be sent through{" "}
        <a href="https://bv2124.vercel.app/" target="_blank" rel="noopener noreferrer">
          the developer’s website
        </a>
        .
      </p>
    </main>
  );
}
