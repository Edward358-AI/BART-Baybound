import type { Metadata } from "next";

import { ISSUES_URL, LegalPage, type LegalSection } from "@/components/pages/LegalPage";
import { AppShell } from "@/components/shell/AppShell";

export const metadata: Metadata = {
  title: "Privacy",
  description: "Baybound has no accounts and keeps no personal data on its servers.",
};

// Draft written 2026-12-02 for the maintainer to proofread before launch (DESIGN.md §11.7).
const SECTIONS: readonly LegalSection[] = [
  {
    heading: "What stays on your device",
    body: (
      <>
        <p>
          Baybound remembers your settings in your browser&apos;s local storage. They never leave
          your device:
        </p>
        <ul>
          <li>Your theme: dark or light</li>
          <li>Your saved stations and the stations you searched for recently</li>
          <li>Your fare type</li>
          <li>That you accepted the disclaimer, and which alerts you dismissed</li>
          <li>Stop alarms you set: the train, your stop, and how early to alert you</li>
          <li>Which rider you are in each Train Sync you joined</li>
          <li>Whether the home page animation already played, for the current visit only</li>
        </ul>
        <p>Clearing your browser&apos;s site data for Baybound removes all of it.</p>
      </>
    ),
  },
  {
    heading: "What reaches our server",
    body: (
      <>
        <p>
          To show departures, trips, and fares, your browser asks our server for them and names the
          stations involved. We answer those requests and don&apos;t keep them.
        </p>
        <p>
          When you start or join a Train Sync, the server holds that sync in memory: its
          six-character code, each rider&apos;s starting station and the name they entered (or
          &quot;Rider 1&quot;, &quot;Rider 2&quot;), the destination, and the planned trip. A sync
          is never written to disk. It&apos;s deleted 4 hours after it starts, or sooner if the
          server restarts.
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
          Baybound has no accounts, ads, analytics, tracking cookies, or tracking pixels. We
          don&apos;t sell or share data, because we don&apos;t collect any.
        </p>
        <p>
          The app&apos;s fonts and map are served from our own server, so opening Baybound
          doesn&apos;t contact Google or a map company. BART&apos;s schedules and live data are
          fetched by our server, so your browser never contacts BART through Baybound.
        </p>
      </>
    ),
  },
  {
    heading: "Location and notifications",
    body: (
      <>
        <p>Baybound never asks for your location. Stop alarms follow your train, not you.</p>
        <p>
          When you set your first stop alarm, your browser may ask whether Baybound can show
          notifications. Your browser keeps that choice, and alarms run in your browser tab, not on
          our server.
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
        Like any website, the company that hosts Baybound may record standard technical details,
        such as IP addresses, browser types, and the pages requested, to run and secure its service.
        We don&apos;t use these details to identify anyone or combine them with anything else.
      </p>
    ),
  },
  {
    heading: "Children",
    body: (
      <p>
        Baybound isn&apos;t directed at children under 13. It doesn&apos;t collect personal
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
        updated="December 2, 2026"
        intro={
          <p>
            Baybound has no accounts and keeps no personal data on its servers. This page explains
            what the app does with the little information it handles.
          </p>
        }
        sections={SECTIONS}
      />
    </AppShell>
  );
}
