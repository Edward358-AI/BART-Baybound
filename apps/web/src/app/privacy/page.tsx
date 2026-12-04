import type { Metadata } from "next";

import { ISSUES_URL, LegalPage, type LegalSection } from "@/components/pages/LegalPage";
import { AppShell } from "@/components/shell/AppShell";
import { buildPageMetadata } from "@/lib/seo";

export const metadata: Metadata = buildPageMetadata({
  title: "Privacy",
  description: "Tidebound has no accounts or tracking, and your settings stay on your device.",
  path: "/privacy",
});

// Checked against the code on 2026-12-03; the maintainer approves it before launch (DESIGN.md
// §11.7). A new storage key, server field, request, or third-party call means an edit here.
const SECTIONS: readonly LegalSection[] = [
  {
    heading: "What stays on your device",
    body: (
      <>
        <p>Tidebound remembers these in your browser&apos;s local storage, not on our server:</p>
        <ul>
          <li>Your theme: dark or light</li>
          <li>Your saved stations and the stations you searched for recently</li>
          <li>Your fare type</li>
          <li>That you accepted the disclaimer, and which alerts you dismissed</li>
          <li>Stop alarms you set: the train, your stop, and how early to alert you</li>
          <li>Which rider you are in each Train Sync you joined</li>
          <li>Whether the home page animation already played, for the current visit only</li>
        </ul>
        <p>Clearing your browser&apos;s site data for Tidebound removes all of it.</p>
        <p>
          Tidebound also caches its pages, code, BART&apos;s schedule, the last live delays and
          alerts, and the server clock offset locally on your device so estimates keep working with
          no signal. If you tap &quot;Save offline map&quot;, the offline street map stays in your
          browser&apos;s local storage until you remove it. Nothing about you leaves your device.
        </p>
      </>
    ),
  },
  {
    heading: "What reaches our server",
    body: (
      <>
        <p>
          To show departures, trips, alerts, and trains, your browser asks our server for them. A
          trip request names the two stations, the time, and your fare type, so the fares come back
          right. While you follow a train or have a stop alarm set, your browser tells the server
          which train to send updates for. It never sends your stop unless you enable background
          stop-alarm notifications. The server answers these requests and doesn&apos;t record them.
        </p>
        <p>
          If you enable background notifications on your device, your browser creates a random Web
          Push endpoint through your browser maker&apos;s push service (Apple, Google, or Mozilla).
          While a stop alarm or Train Sync alert is active, our server keeps that push endpoint, its
          encryption keys, and the active trip/stop or sync code temporarily (up to 4 hours) so it
          can wake your phone&apos;s installed home-screen app when your stop approaches or your
          sync changes—even across routine server restarts. Registrations are automatically deleted
          as soon as the alarm fires, you cancel or leave, or after 4 hours.
        </p>
        <p>
          When you start or join a Train Sync, the server holds that sync temporarily so live
          updates and routine server restarts don&apos;t drop your ride. It keeps the sync&apos;s
          six-character code, and each rider&apos;s starting station and the name they entered (or
          &quot;Rider 1&quot;, &quot;Rider 2&quot;). It also keeps the destination, the meeting
          station and buffer time if you chose them, and the planned trip. Every sync is deleted
          automatically 4 hours after it starts, with no accounts or long-term history.
        </p>
        <p>
          Anyone who has a sync&apos;s code can see its riders, stations, and plan. Share a code
          only with the people you&apos;re riding with.
        </p>
      </>
    ),
  },
  {
    heading: "No tracking",
    body: (
      <>
        <p>
          Tidebound has no accounts, ads, analytics, tracking cookies, or tracking pixels. We never
          sell or share anything the app handles.
        </p>
        <p>
          The app&apos;s fonts and map are served from Tidebound&apos;s own hosting, so opening
          Tidebound doesn&apos;t contact Google or a map company. BART&apos;s schedules are built
          into the app, and our server fetches its live data. Your browser only contacts BART if you
          follow a link to bart.gov.
        </p>
      </>
    ),
  },
  {
    heading: "Location and notifications",
    body: (
      <>
        <p>Tidebound never asks for your location. Stop alarms follow your train, not you.</p>
        <p>
          When you set a stop alarm or join a Train Sync, your browser may ask whether Tidebound can
          show notifications. Your browser keeps that choice. With background notifications enabled
          (including when added to your Home Screen on iOS), Tidebound&apos;s service worker can
          receive push alerts from our server even while your screen is locked; otherwise, alarms
          run in your browser tab only.
        </p>
      </>
    ),
  },
  {
    heading: "Link previews",
    body: (
      <p>
        When you paste a sync link into a chat app, that app fetches a preview from us and may cache
        it. The preview shows only the sync code, never names, stations, or destinations.
      </p>
    ),
  },
  {
    heading: "Hosting logs",
    body: (
      <p>
        Like any website, the companies that host Tidebound&apos;s website, map, and server may
        record standard technical details, such as IP addresses, browser types, and the pages
        requested, to run and secure their services. We don&apos;t use these details to identify
        anyone or combine them with anything else.
      </p>
    ),
  },
  {
    heading: "Children",
    body: (
      <p>
        Tidebound isn&apos;t directed at children under 13. It doesn&apos;t collect personal
        information from anyone, including children.
      </p>
    ),
  },
  {
    heading: "Changes and questions",
    body: (
      <p>
        If this policy changes, we&apos;ll update this page and the date at the top. For questions,
        open an issue on <a href={ISSUES_URL}>GitHub</a>.
      </p>
    ),
  },
];

export default function PrivacyPage() {
  return (
    <AppShell>
      <LegalPage
        title="Privacy"
        updated="December 3, 2026"
        intro={
          <p>
            Tidebound has no accounts and no tracking. Your settings stay on your device. The only
            thing our server holds about you is a Train Sync you start or join, and it&apos;s
            deleted within 4 hours. This page explains the details.
          </p>
        }
        sections={SECTIONS}
      />
    </AppShell>
  );
}
